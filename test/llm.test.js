import assert from 'node:assert/strict';
import { toAnthropicMessages, fromAnthropicResponse, AnthropicLLM, createLLM } from '../src/llm.js';
import { toolSchemas } from '../src/tools.js';

// Verlauf im OpenAI-Format, wie ihn der Agent führt
const history = [
  { role: 'system', content: 'SYS' },
  { role: 'user', content: 'Auftrag' },
  { role: 'assistant', content: 'Ich schaue mich um.', tool_calls: [
    { id: 't1', type: 'function', function: { name: 'look_around', arguments: '{}' } },
    { id: 't2', type: 'function', function: { name: 'chat', arguments: '{"message":"hi"}' } },
  ] },
  { role: 'tool', tool_call_id: 't1', content: 'Wald' },
  { role: 'tool', tool_call_id: 't2', content: 'Gesendet.' },
  { role: 'user', content: 'Zustand jetzt: ...' },
];
const { system, messages } = toAnthropicMessages(history);
assert.equal(system, 'SYS');
assert.deepEqual(messages.map((m) => m.role), ['user', 'assistant', 'user'], 'Rollen wechseln sich ab');
assert.equal(messages[1].content[1].type, 'tool_use');
assert.deepEqual(messages[1].content[2].input, { message: 'hi' });
assert.deepEqual(messages[2].content.map((b) => b.type), ['tool_result', 'tool_result', 'text'], 'tool_results zuerst');

// Antwort zurückübersetzen
const r = fromAnthropicResponse({ content: [
  { type: 'text', text: 'Ich hole Holz.' },
  { type: 'tool_use', id: 'toolu_1', name: 'collect_block', input: { name: 'log', count: 3 } },
] });
assert.equal(r.content, 'Ich hole Holz.');
assert.equal(r.toolCalls[0].name, 'collect_block');
assert.equal(r.toolCalls[0].args.count, 3);
assert.equal(r.historyEntry.tool_calls[0].id, 'toolu_1');

// Kompletter Request gegen ein gemocktes fetch
let sent;
globalThis.fetch = async (url, opts) => {
  sent = { url, headers: opts.headers, body: JSON.parse(opts.body) };
  return { ok: true, json: async () => ({ content: [{ type: 'tool_use', id: 'x', name: 'done', input: { success: true, summary: 'ok' } }] }) };
};
const llm = new AnthropicLLM({ apiKey: 'sk-test', model: 'claude-haiku-5-5' });
const out = await llm.chat(history, toolSchemas);
assert.equal(sent.url, 'https://api.anthropic.com/v1/messages');
assert.equal(sent.headers['x-api-key'], 'sk-test');
assert.equal(sent.headers['anthropic-version'], '2023-06-01');
assert.equal(sent.body.tools.length, toolSchemas.length);
assert.ok(sent.body.tools[0].input_schema);
assert.equal(out.toolCalls[0].name, 'done');

// Factory
assert.equal(createLLM({ LLM_PROVIDER: 'anthropic', ANTHROPIC_API_KEY: 'k' }).provider, 'anthropic');
assert.equal(createLLM({}).provider, 'openai');

console.log('✔ LLM-Tests bestanden');
