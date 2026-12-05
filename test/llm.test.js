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

assert.equal('temperature' in sent.body, false, 'Anthropic schickt standardmäßig keine temperature');

// Modell lehnt temperature ab -> einmal ohne wiederholen, danach dauerhaft weglassen
const bodies = [];
globalThis.fetch = async (url, opts) => {
  const body = JSON.parse(opts.body);
  bodies.push(body);
  if ('temperature' in body) {
    return { ok: false, status: 400, text: async () => '{"type":"error","error":{"type":"invalid_request_error","message":"`temperature` is deprecated for this model."}}' };
  }
  return { ok: true, json: async () => ({ content: [{ type: 'text', text: 'ok' }] }) };
};
const warmLLM = new AnthropicLLM({ apiKey: 'k', model: 'm', temperature: 0.3 });
const origWarn = console.warn; console.warn = () => {};
assert.equal((await warmLLM.chat(history, toolSchemas)).content, 'ok');
assert.equal((await warmLLM.chat(history, toolSchemas)).content, 'ok');
console.warn = origWarn;
assert.equal(bodies.length, 3, '1 Fehlversuch + 2 erfolgreiche Aufrufe');
assert.equal('temperature' in bodies[2], false);

// Andere 400er werden nicht verschluckt
globalThis.fetch = async () => ({ ok: false, status: 400, text: async () => 'max_tokens too large' });
await assert.rejects(new AnthropicLLM({ apiKey: 'k', model: 'm' }).chat(history, toolSchemas), /max_tokens/);

// Factory
assert.equal(createLLM({ LLM_PROVIDER: 'anthropic', ANTHROPIC_API_KEY: 'k' }).provider, 'anthropic');
assert.equal(createLLM({}).provider, 'openai');

console.log('✔ LLM-Tests bestanden');
