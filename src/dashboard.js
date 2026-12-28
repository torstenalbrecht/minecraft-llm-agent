// Web dashboard: live log of thoughts/actions, status, command input.
// The 3D view comes from prismarine-viewer (its own port) and is embedded by iframe.
// No additional dependencies: node:http + server-sent events.

import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const PUBLIC_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');

export class Dashboard {
  constructor({ port = 3000, viewerPort = 3007, viewerUrl = '', password = '', historySize = 400, model = '' } = {}) {
    this.port = port;
    this.viewerPort = viewerPort;
    this.viewerUrl = viewerUrl;
    this.password = password;
    this.historySize = historySize;
    this.model = model;
    this.history = [];
    this.clients = new Set();
    this.bot = null;
    this.agent = null;
    this.onCommand = null;
    this.onAutopilot = null;
    this.extra = () => ({});
  }

  attach(bot, agent, onCommand) {
    this.bot = bot;
    this.agent = agent;
    this.onCommand = onCommand;
    agent.on('event', (e) => this.publish(e));
  }

  detach() {
    this.bot = null;
    this.agent = null;
  }

  publish(event) {
    this.history.push(event);
    if (this.history.length > this.historySize) this.history.shift();
    this.send('event', event);
  }

  send(name, data) {
    const payload = `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const res of this.clients) res.write(payload);
  }

  state() {
    let extra = {};
    try {
      extra = this.extra() ?? {};
    } catch {
      /* doesn't matter */
    }
    const bot = this.bot;
    if (!bot?.entity) return { connected: false, model: this.model, ...extra };
    const p = bot.entity.position;
    const t = bot.time?.timeOfDay ?? 0;
    return {
      ...extra,
      connected: true,
      dimension: String(bot.game?.dimension || '').replace('minecraft:', ''),
      model: this.model,
      username: bot.username,
      version: bot.version,
      position: { x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z) },
      health: Math.round(bot.health ?? 0),
      food: Math.round(bot.food ?? 0),
      isDay: t < 13000 || t > 23000,
      held: bot.heldItem?.name ?? null,
      inventory: bot.inventory.items().map((i) => ({ name: i.name, count: i.count })),
      busy: !!this.agent?.busy,
      task: this.agent?.task ?? null,
      step: this.agent?.step ?? 0,
      maxSteps: this.agent?.maxSteps ?? 0,
      players: Object.keys(bot.players || {}).filter((n) => n !== bot.username),
    };
  }

  authorized(req) {
    if (!this.password) return true;
    const h = req.headers.authorization || '';
    if (!h.startsWith('Basic ')) return false;
    const [, pass] = Buffer.from(h.slice(6), 'base64').toString().split(':');
    return pass === this.password;
  }

  start() {
    const server = http.createServer(async (req, res) => {
      if (!this.authorized(req)) {
        res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="minecraft-llm-agent"' });
        return res.end('Passwort nötig');
      }
      const url = new URL(req.url, 'http://x');
      // Treat HEAD like GET (e.g. curl -I, uptime checks); Node then sends no body
      const method = req.method === 'HEAD' ? 'GET' : req.method;
      if (method !== 'GET' && fromOtherSite(req)) return json(res, 403, { error: 'Anfrage von fremder Seite abgelehnt' });
      try {
        if (method === 'GET' && url.pathname === '/') {
          const html = (await readFile(path.join(PUBLIC_DIR, 'index.html'), 'utf8')).replace('__VIEWER_PORT__', String(this.viewerPort))
            // insert as a JS string literal; escape < so that nothing breaks out of the <script>
            .replace('__VIEWER_URL__', JSON.stringify(this.viewerUrl || '').replace(/</g, '\\u003c'));
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
          return res.end(html);
        }
        if (method === 'GET' && url.pathname === '/events') {
          res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
          res.write(`event: history\ndata: ${JSON.stringify(this.history)}\n\n`);
          res.write(`event: state\ndata: ${JSON.stringify(this.state())}\n\n`);
          this.clients.add(res);
          req.on('close', () => this.clients.delete(res));
          return;
        }
        if (method === 'GET' && url.pathname === '/state') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          return res.end(JSON.stringify(this.state()));
        }
        if (method === 'POST' && url.pathname === '/command') {
          const body = await readBody(req);
          const text = String(body.text || '').trim().slice(0, 500);
          if (!text) return json(res, 400, { error: 'leer' });
          if (!this.onCommand) return json(res, 503, { error: 'Bot nicht verbunden' });
          this.onCommand('Web', text);
          return json(res, 202, { ok: true });
        }
        if (method === 'POST' && url.pathname === '/autopilot') {
          const body = await readBody(req);
          if (body.paused) this.agent?.cancel();
          this.onAutopilot?.(!!body.paused);
          return json(res, 200, { ok: true });
        }
        if (method === 'POST' && url.pathname === '/stop') {
          this.agent?.cancel();
          this.publish({ type: 'task', text: 'Abbruch über das Dashboard', time: Date.now() });
          return json(res, 200, { ok: true });
        }
        res.writeHead(404);
        res.end('Nicht gefunden');
      } catch (err) {
        json(res, 500, { error: err.message });
      }
    });

    // Status once per second to all browsers
    setInterval(() => {
      if (this.clients.size) this.send('state', this.state());
    }, 1000);
    // Keepalive against proxy timeouts (e.g. Cloudflare Tunnel)
    setInterval(() => {
      for (const res of this.clients) res.write(': ping\n\n');
    }, 25_000);

    server.listen(this.port, () => console.log(`[web] Dashboard at http://localhost:${this.port}`));
    return server;
  }
}

// Without this check any website could give the bot commands through the visitor's browser, even with
// WEB_PASSWORD, because the browser sends the password along. Browsers set these headers themselves,
// pages can't fake them. Programs such as curl send neither and are not affected.
function fromOtherSite(req) {
  const site = req.headers['sec-fetch-site'];
  if (site) return site !== 'same-origin' && site !== 'none';
  const origin = req.headers.origin; // old browsers and plain http addresses in the local network
  if (origin === undefined) return false;
  try {
    return new URL(origin).host !== String(req.headers.host || '').toLowerCase();
  } catch {
    return true; // "null"
  }
}

function json(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(data));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (c) => {
      data += c;
      if (data.length > 10_000) req.destroy();
    });
    req.on('end', () => {
      try {
        resolve(data ? JSON.parse(data) : {});
      } catch (e) {
        reject(e);
      }
    });
    req.on('error', reject);
  });
}
