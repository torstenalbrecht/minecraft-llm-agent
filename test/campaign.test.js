// Code-Ausführung, Skill-Bibliothek, Spielstand und Kampagne – ohne Minecraft-Server.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CodeRunner } from '../src/coderunner.js';
import { SkillStore, StateStore } from '../src/store.js';
import { Campaign, MILESTONES } from '../src/campaign.js';
import { Agent } from '../src/agent.js';
import { normalizeMessage } from '../src/llm.js';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcagent-'));
const skills = new SkillStore(dir);
const state = new StateStore(dir);

// ---------- Fake-Bot ----------
let inv = [];
const bot = {
  health: 20, food: 20, username: 'LLMBot',
  game: { dimension: 'overworld' },
  entity: { position: { x: 1, y: 64, z: 2 } },
  inventory: { items: () => inv, get slots() { return inv; } },
  findBlock: () => null,
  pathfinder: { setGoal() {} },
  clearControlStates() {},
  chat() {},
};
const mcData = { blocksByName: { crafting_table: { id: 1 }, furnace: { id: 2 }, end_portal_frame: { id: 3 } } };

// ---------- CodeRunner ----------
const calls = [];
const runner = new CodeRunner(bot, {
  mcData, skillStore: skills, stateStore: state, timeoutMs: 2000,
  actions: { craft: async (a) => { calls.push(a); return `${a.item} gecraftet`; } },
});

let r = await runner.run(`log('Gesundheit', bot.health); const x = await actions.craft({item:'stick'}); return { x, y: bot.entity.position.y };`);
assert.ok(r.ok, r.output);
assert.match(r.output, /Gesundheit 20/);
assert.match(r.output, /"y":64/);
assert.equal(JSON.stringify(calls), '[{"item":"stick"}]'); // Objekte aus dem vm-Kontext haben einen anderen Prototyp

r = await runner.run(`const a = 1;\nthrow new Error('kaputt');`);
assert.equal(r.ok, false);
assert.match(r.output, /kaputt.*Zeile 2/);

r = await runner.run(`this is not js`);
assert.equal(r.ok, false);

// Zeitlimit + danach blockierter Bot-Zugriff
const r2 = await runner.run(`while (true) { await sleep(50); bot.health; }`, { timeoutMs: 300 });
assert.equal(r2.ok, false);
assert.match(r2.output, /Zeitlimit/);

// Synchrone Endlosschleife wird vom vm-Timeout gestoppt
const r3 = await runner.run(`while (true) {}`, { timeoutMs: 10000 });
assert.equal(r3.ok, false);

// Gedächtnis aus dem Code
r = await runner.run(`memory.set('basis', '10 64 -20'); return memory.get('basis');`);
assert.match(r.output, /10 64 -20/);
assert.equal(state.getNote('basis'), '10 64 -20');

// ---------- Skills ----------
assert.throws(() => skills.save({ name: 'x y', description: 'd', code: 'return 1' }));
assert.throws(() => skills.save({ name: 'broken', description: 'd', code: 'return (' }));
skills.save({ name: 'double', description: 'verdoppelt args.n', code: 'log("rechne"); return args.n * 2;' });
r = await runner.run(`return await skills.double({ n: 21 });`);
assert.match(r.output, /Rückgabe: 42/);
assert.equal(skills.get('double').uses, 1);
skills.save({ name: 'double', description: 'v2', code: 'return args.n * 2;' });
assert.equal(skills.get('double').version, 2);
assert.match(skills.summary(), /skills\.double/);

// ---------- Kampagne ----------
const camp = new Campaign(state, { target: 'diamond_pickaxe' });
assert.equal(camp.current().id, 'wood');
inv = [{ name: 'oak_log', count: 5 }];
assert.deepEqual(camp.check(bot, mcData).map((m) => m.id), ['wood']);
assert.equal(camp.current().id, 'crafting_table');
assert.match(camp.taskFor(), /Werkbank/);

// Sprung: Eisenspitzhacke im Inventar -> frühere Etappen gelten als erreicht
inv = [{ name: 'iron_pickaxe', count: 1 }, { name: 'iron_sword', count: 1 }];
camp.check(bot, mcData);
for (const id of ['crafting_table', 'wooden_pickaxe', 'stone_pickaxe', 'iron', 'iron_gear']) assert.ok(camp.achieved(id), id);
assert.equal(camp.achieved('furnace'), true, 'durch spätere Etappe impliziert');
assert.equal(camp.current().id, 'bucket');

// Tod wird im nächsten Auftrag erwähnt
state.addDeath({ position: '5, 12, 5', dimension: 'overworld', reason: 'LLMBot tried to swim in lava' });
assert.match(camp.taskFor(), /lava/);

inv = [{ name: 'diamond_pickaxe', count: 1 }];
camp.check(bot, mcData);
assert.ok(camp.done());
assert.equal(camp.current(), null);

// Persistenz: neu laden
const state2 = new StateStore(dir);
assert.ok(new Campaign(state2).done());
assert.equal(state2.getNote('basis'), '10 64 -20');
assert.equal(new Campaign(state2, { target: 'dragon' }).current().id, 'obsidian');
assert.equal(MILESTONES.at(-1).id, 'dragon');

// ---------- Agent: Kontext kürzen + Budget ----------
const a = new Agent(bot, {}, { mcData, stateStore: state, log: () => {}, maxMessages: 10, keepMessages: 6 });
const msgs = [{ role: 'system', content: 's' }, { role: 'user', content: 'u' }];
for (let i = 0; i < 6; i++) {
  msgs.push({ role: 'assistant', content: '', tool_calls: [{ id: `c${i}`, type: 'function', function: { name: 'x', arguments: '{}' } }] });
  msgs.push({ role: 'tool', tool_call_id: `c${i}`, content: 'r' });
  msgs.push({ role: 'user', content: `obs${i}` });
}
a.trim(msgs);
assert.ok(msgs.length <= 10);
assert.equal(msgs[2].role, 'user');
assert.match(msgs[2].content, /ausgeblendet/);
// nach dem Schnitt beginnt kein tool-Ergebnis ohne vorherigen Aufruf
for (let i = 1; i < msgs.length; i++) if (msgs[i].role === 'tool') assert.ok(['assistant', 'tool'].includes(msgs[i - 1].role));

const llm = { chat: async () => ({ ...normalizeMessage({ content: '', tool_calls: [{ id: '1', function: { name: 'done', arguments: '{"success":true,"summary":"ok"}' } }] }), usage: { input: 900, output: 200 } }) };
const before = state.data.usage.input + state.data.usage.output;
const b = new Agent(bot, llm, { mcData, stateStore: state, log: () => {}, observe: () => 'x', maxTotalTokens: before + 1000 });
assert.equal((await b.run('eins')).success, true);
const blocked = await b.run('zwei');
assert.equal(blocked.budget, true, 'Budget greift');
assert.match(state.recentJournal(1)[0], /eins -> ok/);

fs.rmSync(dir, { recursive: true, force: true });
console.log('✔ Kampagnen-/Code-Tests bestanden');
process.exit(0);
