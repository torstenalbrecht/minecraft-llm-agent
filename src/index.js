import 'dotenv/config';
import mineflayer from 'mineflayer';
import pathfinderPkg from 'mineflayer-pathfinder';
import { plugin as collectBlock } from 'mineflayer-collectblock';
import minecraftData from 'minecraft-data';

import { createLLM } from './llm.js';
import { Agent } from './agent.js';
import { tools, eatBest } from './tools.js';
import { Dashboard } from './dashboard.js';
import { CodeRunner } from './coderunner.js';
import { SkillStore, StateStore } from './store.js';
import { Campaign, MILESTONES } from './campaign.js';

const { pathfinder, Movements } = pathfinderPkg;

// Load the 3D view optionally: without 'canvas' the bot still runs, just without 3D
let mineflayerViewer = null;
try {
  mineflayerViewer = (await import('prismarine-viewer')).default.mineflayer;
} catch (err) {
  console.warn('[web] prismarine-viewer could not be loaded (3D view off):', err.message.split('\n')[0]);
}

const env = process.env;

// chat | autonomous | campaign (German names and common typos are accepted)
const MODE_ALIASES = {
  chat: 'chat',
  autonomous: 'autonomous', autonom: 'autonomous', autonomus: 'autonomous',
  campaign: 'campaign', kampagne: 'campaign', campain: 'campaign', campagne: 'campaign',
};
const rawMode = (env.MODE || (env.AUTONOMOUS === 'true' ? 'autonomous' : 'chat')).trim().toLowerCase();
const mode = MODE_ALIASES[rawMode];
if (!mode) {
  console.error(`[cfg] Unknown MODE "${env.MODE}". Allowed: chat, autonomous, campaign.`);
  process.exit(1);
}
if (rawMode !== mode) console.warn(`[cfg] MODE "${env.MODE}" understood as "${mode}" – please correct it in the .env.`);

const cfg = {
  host: env.MC_HOST || 'localhost',
  port: Number(env.MC_PORT || 25565),
  username: env.MC_USERNAME || 'LLMBot',
  auth: env.MC_AUTH || 'offline',
  version: env.MC_VERSION || undefined,
  prefix: env.COMMAND_PREFIX ?? '!',
  maxSteps: Number(env.MAX_STEPS || (mode === 'campaign' ? 40 : 25)),
  idleSeconds: Number(env.AUTONOMOUS_IDLE_SECONDS || (mode === 'campaign' ? 3 : 20)),
  codeEnabled: env.CODE_ENABLED !== 'false',
  codeTimeout: Number(env.CODE_TIMEOUT_SECONDS || 120),
  dataDir: env.DATA_DIR || './data',
  target: env.CAMPAIGN_TARGET || 'diamond_pickaxe',
  maxTotalTokens: Number(env.MAX_TOTAL_TOKENS || 0),
  web: env.WEB_ENABLED !== 'false',
  webPort: Number(env.WEB_PORT || 3000),
  viewerPort: Number(env.VIEWER_PORT || 3007),
  viewerUrl: env.VIEWER_URL || '',
  viewerFirstPerson: env.VIEWER_FIRST_PERSON === 'true',
  viewDistance: Number(env.VIEWER_DISTANCE || 6),
};

const llm = createLLM();
const skillStore = new SkillStore(cfg.dataDir);
const stateStore = new StateStore(cfg.dataDir);
const campaign = new Campaign(stateStore, { target: cfg.target });
const autopilot = { paused: env.START_PAUSED === 'true', attempts: {} };

const dashboard = cfg.web
  ? new Dashboard({
      port: cfg.webPort,
      viewerPort: cfg.viewerPort,
      viewerUrl: cfg.viewerUrl,
      password: env.WEB_PASSWORD || '',
      model: `${llm.provider}:${llm.model}`,
    })
  : null;
if (dashboard) {
  dashboard.extra = () => ({
    mode,
    paused: autopilot.paused,
    campaign: mode === 'campaign' ? campaign.summary() : null,
    usage: { ...stateStore.data.usage, limit: cfg.maxTotalTokens },
    skills: skillStore.list().map((s) => ({ name: s.name, description: s.description, uses: s.uses, failures: s.failures, version: s.version })),
    notes: stateStore.data.notes,
  });
  dashboard.onAutopilot = (paused) => {
    autopilot.paused = paused;
    dashboard.publish({ type: 'task', text: paused ? 'Autopilot pausiert' : 'Autopilot läuft weiter', time: Date.now() });
  };
  dashboard.start();
}

console.log(`[cfg] Mode: ${mode}${mode === 'campaign' ? `, target: ${campaign.target}` : ''} | LLM: ${llm.provider}:${llm.model} | Code: ${cfg.codeEnabled ? 'on' : 'off'}`);

const AUTONOMOUS_TASK =
  'Spiele selbstständig weiter: überlebe, sammle sinnvolle Ressourcen und verbessere deine Ausrüstung. ' +
  'Wähle EIN konkretes nächstes Teilziel, erledige es und rufe dann done auf.';

function start() {
  const bot = mineflayer.createBot({
    host: cfg.host,
    port: cfg.port,
    username: cfg.username,
    auth: cfg.auth,
    version: cfg.version,
  });

  bot.loadPlugin(pathfinder);
  bot.loadPlugin(collectBlock);

  let agent;
  let mcData;
  let idleTimer;
  let lastOwnMessage = '';

  const announce = (text, type = 'task') => {
    console.log(`[campaign] ${text}`);
    dashboard?.publish({ type, text, time: Date.now() });
  };

  const handle = async (username, message) => {
    if (!agent || username === bot.username) return;
    const text = message.trim();
    if (text === 'stop') {
      agent.cancel();
      bot.chat('Okay, gestoppt.');
      return;
    }
    if (text === 'pause' || text === 'weiter') {
      autopilot.paused = text === 'pause';
      if (autopilot.paused) agent.cancel();
      bot.chat(autopilot.paused ? 'Autopilot pausiert.' : 'Autopilot läuft weiter.');
      return;
    }
    const res = await agent.run(text, { from: username });
    bot.chat(`${res.success ? '✔' : '✘'} ${res.summary}`.slice(0, 250));
  };

  const checkMilestones = () => {
    if (mode !== 'campaign') return;
    for (const m of campaign.check(bot, mcData)) {
      announce(`🏁 Meilenstein erreicht: ${m.title}`, 'milestone');
      bot.chat(`Meilenstein erreicht: ${m.title}!`);
    }
  };

  // One cycle of the autopilot (autonomous or campaign)
  const autopilotTick = async () => {
    if (!agent || agent.busy || autopilot.paused) return;
    if (Date.now() - agent.lastActivity < cfg.idleSeconds * 1000) return;
    if (agent.budgetExceeded()) return;

    if (mode === 'autonomous') {
      await agent.run(AUTONOMOUS_TASK, { from: 'Autopilot' });
      return;
    }

    checkMilestones();
    if (campaign.done()) {
      autopilot.paused = true;
      announce(`🎉 Kampagnenziel "${campaign.target}" erreicht! Für mehr: CAMPAIGN_TARGET weiter setzen (z. B. dragon).`, 'milestone');
      bot.chat('Kampagnenziel erreicht!');
      return;
    }
    const cur = campaign.current();
    const tries = autopilot.attempts[cur.id] ?? 0;
    let task = campaign.taskFor();
    if (tries >= 2) {
      task += `\nDu versuchst diese Etappe schon zum ${tries + 1}. Mal. Wähle bewusst einen ANDEREN Ansatz als zuvor (siehe bisherige Aufträge), z. B. anderen Ort, anderes Vorgehen, eigenen Code.`;
    }
    const res = await agent.run(task, { from: 'Kampagne' });
    checkMilestones();
    if (campaign.current()?.id === cur.id) autopilot.attempts[cur.id] = tries + 1;
    if (res.budget) {
      autopilot.paused = true;
      announce('Token-Budget erreicht – Autopilot pausiert.', 'error');
    }
    // Don't repeat recurring LLM errors (e.g. a wrong API key) endlessly and expensively
    if (/^Fehler: LLM-HTTP 4\d\d/.test(res.summary)) {
      autopilot.paused = true;
      announce('LLM-Anfrage abgelehnt – Autopilot pausiert. Konfiguration prüfen, dann im Dashboard oder mit !weiter fortsetzen.', 'error');
    }
  };

  bot.once('spawn', () => {
    mcData = minecraftData(bot.version);
    const moves = new Movements(bot);
    moves.canDig = true;
    moves.allow1by1towers = true;
    bot.pathfinder.setMovements(moves);

    // Make the fixed tools available in the code as actions.<name>() as well
    const toolCtx = { mcData, skillStore, stateStore };
    const actions = Object.fromEntries(
      tools
        .filter((t) => !['run_code', 'save_skill', 'done', 'look_around'].includes(t.name))
        .map((t) => [t.name, (args) => t.run(bot, args, toolCtx)]),
    );
    const runner = cfg.codeEnabled
      ? new CodeRunner(bot, { mcData, skillStore, stateStore, actions, timeoutMs: cfg.codeTimeout * 1000 })
      : null;

    agent = new Agent(bot, llm, {
      mcData,
      maxSteps: cfg.maxSteps,
      runner,
      skillStore,
      stateStore,
      maxTotalTokens: cfg.maxTotalTokens,
    });
    console.log(`[bot] Spawned as ${bot.username} (MC ${bot.version})`);
    bot.chat(`Hallo! Modus: ${mode}. "${cfg.prefix}<Auftrag>", "${cfg.prefix}stop", "${cfg.prefix}pause", "${cfg.prefix}weiter".`);

    if (dashboard) {
      dashboard.attach(bot, agent, handle);
      if (mineflayerViewer) {
        try {
          mineflayerViewer(bot, { port: cfg.viewerPort, firstPerson: cfg.viewerFirstPerson, viewDistance: cfg.viewDistance });
          console.log(`[web] 3D view at http://localhost:${cfg.viewerPort}`);
          bot.on('path_update', (r) => {
            if (!r.path?.length) return;
            bot.viewer.drawLine('path', r.path.map((p) => p.offset(0, 0.5, 0)), 0x6ea8fe);
          });
          bot.on('goal_reached', () => bot.viewer.erase('path'));
        } catch (err) {
          console.error('[web] 3D view not available:', err.message);
        }
      }
    }

    // Reflex without the LLM: eat when hungry
    bot.on('health', async () => {
      if (bot.food < 14 && !agent.busy) {
        try { await eatBest(bot, mcData); } catch { /* doesn't matter */ }
      }
    });

    if (mode !== 'chat') {
      let ticking = false;
      idleTimer = setInterval(async () => {
        if (ticking) return;
        ticking = true;
        try { await autopilotTick(); } catch (err) { console.error('[autopilot]', err); } finally { ticking = false; }
      }, 2000);
    }
  });

  // Remember the last system message about the bot -> cause of death
  bot.on('messagestr', (msg, position) => {
    if (position !== 'chat' && msg.includes(bot.username)) lastOwnMessage = msg;
  });

  bot.on('chat', (username, message) => {
    dashboard?.publish({ type: 'chat', text: `<${username}> ${message}`, time: Date.now() });
    if (cfg.prefix && message.startsWith(cfg.prefix)) handle(username, message.slice(cfg.prefix.length));
  });
  bot.on('whisper', (username, message) => {
    dashboard?.publish({ type: 'chat', text: `${username} flüstert: ${message}`, time: Date.now() });
    handle(username, message);
  });

  bot.on('death', () => {
    const p = bot.entity?.position;
    const death = {
      position: p ? `${Math.floor(p.x)}, ${Math.floor(p.y)}, ${Math.floor(p.z)}` : 'unbekannt',
      dimension: String(bot.game?.dimension || '').replace('minecraft:', ''),
      reason: lastOwnMessage || 'unbekannt',
      milestone: campaign.current()?.id ?? null,
    };
    stateStore.addDeath(death);
    agent?.cancel();
    console.log('[bot] Died:', death);
    dashboard?.publish({ type: 'error', text: `💀 Gestorben bei ${death.position} (${death.dimension}): ${death.reason}`, time: Date.now() });
  });

  bot.on('entityDead', (entity) => {
    if (entity?.name === 'ender_dragon' && campaign.mark('dragon')) {
      announce('🐉 Der Enderdrache ist besiegt! Minecraft durchgespielt.', 'milestone');
      bot.chat('Der Enderdrache ist besiegt!');
    }
  });

  bot.on('kicked', (reason) => console.log('[bot] Kicked:', reason));
  bot.on('error', (err) => console.error('[bot] Error:', err.message));
  bot.on('end', () => {
    clearInterval(idleTimer);
    agent?.cancel();
    agent?.removeAllListeners('event');
    try { bot.viewer?.close(); } catch { /* doesn't matter */ }
    dashboard?.detach();
    stateStore.save();
    console.log('[bot] Connection closed – trying again in 10s');
    setTimeout(start, 10_000);
  });
}

// Shut down cleanly: save the game state
for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    stateStore.save();
    process.exit(0);
  });
}

if (!MILESTONES.some((m) => m.id === cfg.target)) {
  console.warn(`[cfg] Unknown CAMPAIGN_TARGET "${cfg.target}" – using diamond_pickaxe. Possible: ${MILESTONES.map((m) => m.id).join(', ')}`);
}

start();
