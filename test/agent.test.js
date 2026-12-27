// Tests the thinking loop without a Minecraft server and without a real LLM.
import assert from 'node:assert/strict';
import { Agent } from '../src/agent.js';
import { normalizeMessage, parseArgs } from '../src/llm.js';

// --- parseArgs / normalizeMessage ---
assert.deepEqual(parseArgs('{"a":1}'), { a: 1 });
assert.deepEqual(parseArgs("{'a':1}"), { a: 1 });
assert.deepEqual(parseArgs(''), {});
const n = normalizeMessage({ content: null, tool_calls: [{ id: 'x', function: { name: 'chat', arguments: '{"message":"hi"}' } }] });
assert.equal(n.toolCalls[0].args.message, 'hi');
assert.equal(n.historyEntry.tool_calls[0].function.name, 'chat');

// --- Fake bot ---
const said = [];
const bot = {
  chat: (m) => said.push(m),
  pathfinder: { setGoal() {} },
  clearControlStates() {},
};

// --- Fake LLM: first chat, then done ---
const script = [
  { content: 'Ich grüße.', tool_calls: [{ id: '1', function: { name: 'chat', arguments: '{"message":"Hallo Welt"}' } }] },
  { content: '', tool_calls: [{ id: '2', function: { name: 'done', arguments: '{"success":true,"summary":"Gegrüßt"}' } }] },
];
const seen = [];
const llm = { chat: async (messages) => { seen.push(messages.length); return normalizeMessage(script.shift()); } };

const agent = new Agent(bot, llm, { mcData: {}, observe: () => 'Position: 0,64,0', log: () => {} });
const res = await agent.run('Sag hallo', { from: 'T' });

assert.equal(res.success, true);
assert.equal(res.summary, 'Gegrüßt');
assert.deepEqual(said, ['Hallo Welt']);
assert.equal(agent.journal.length, 1);
assert.ok(seen[1] > seen[0], 'Verlauf wächst um Tool-Ergebnis + Beobachtung');

// step limit
const loopLlm = { chat: async () => normalizeMessage({ content: '', tool_calls: [{ id: 'l', function: { name: 'look_around', arguments: '{}' } }] }) };
const a2 = new Agent(bot, loopLlm, { mcData: {}, maxSteps: 3, observe: () => 'x', log: () => {} });
const r2 = await a2.run('endlos');
assert.equal(r2.success, false);
assert.match(r2.summary, /Schrittlimit/);

console.log('✔ all tests passed');
