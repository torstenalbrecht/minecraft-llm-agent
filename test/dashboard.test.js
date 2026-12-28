import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { Dashboard } from '../src/dashboard.js';

const agent = Object.assign(new EventEmitter(), { busy: false, task: null, step: 0, maxSteps: 25, cancel() { this.cancelled = true; } });
const bot = {
  username: 'LLMBot', version: '1.21.4', health: 18, food: 15, time: { timeOfDay: 1000 }, heldItem: null, players: { T: {} },
  entity: { position: { x: 10.5, y: 64, z: -3.2 } },
  inventory: { items: () => [{ name: 'oak_log', count: 4 }] },
};
const commands = [];
const port = 3999;
const d = new Dashboard({ port, viewerPort: 3998, model: 'anthropic:claude-haiku-5-5' });
const server = d.start();
d.attach(bot, agent, (from, text) => commands.push([from, text]));
await new Promise((r) => setTimeout(r, 100));
const base = `http://localhost:${port}`;

const html = await (await fetch(base + '/')).text();
assert.ok(html.includes(':3998/'), 'Viewer-Port eingesetzt');

assert.equal((await fetch(base + '/', { method: 'HEAD' })).status, 200, 'HEAD liefert 200');
const st = await (await fetch(base + '/state')).json();
assert.deepEqual(st.position, { x: 10, y: 64, z: -4 });
assert.equal(st.inventory[0].name, 'oak_log');

const c = await fetch(base + '/command', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: 'Sammle Holz' }) });
assert.equal(c.status, 202);
assert.deepEqual(commands, [['Web', 'Sammle Holz']]);

// Commands only from our own page, not from other websites
const post = (headers) => fetch(base + '/command', { method: 'POST', headers, body: '{"text":"x"}' }).then((r) => r.status);
assert.equal(await post({ 'Sec-Fetch-Site': 'cross-site' }), 403);
assert.equal(await post({ Origin: 'https://evil.example' }), 403);
assert.equal(await post({ Origin: 'null' }), 403);
assert.equal(commands.length, 1, 'refused commands must not reach the bot');
assert.equal(await post({ Origin: base }), 202);

// SSE: the agent's events arrive in the browser
const ctrl = new AbortController();
const res = await fetch(base + '/events', { signal: ctrl.signal });
const reader = res.body.getReader();
agent.emit('event', { type: 'thought', text: 'Ich brauche Holz', time: Date.now() });
let buf = '';
while (!buf.includes('Ich brauche Holz')) buf += new TextDecoder().decode((await reader.read()).value);
ctrl.abort();

await fetch(base + '/stop', { method: 'POST' });
assert.ok(agent.cancelled);

// Separate viewer domain
const d3 = new Dashboard({ port: port + 2, viewerUrl: 'https://mc-view.example.com/' });
d3.start();
await new Promise((r) => setTimeout(r, 100));
const html3 = await (await fetch(`http://localhost:${port + 2}/`)).text();
assert.ok(html3.includes('const VIEWER_URL = "https://mc-view.example.com/"'));
assert.ok(html.includes('const VIEWER_URL = ""'), 'ohne VIEWER_URL leer');

// Password protection
const d2 = new Dashboard({ port: port + 1, password: 'geheim' });
const s2 = d2.start();
await new Promise((r) => setTimeout(r, 100));
assert.equal((await fetch(`http://localhost:${port + 1}/state`)).status, 401);
const ok = await fetch(`http://localhost:${port + 1}/state`, { headers: { Authorization: 'Basic ' + Buffer.from('x:geheim').toString('base64') } });
assert.equal(ok.status, 200);

console.log('✔ Dashboard tests passed');
process.exit(0);
