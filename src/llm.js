// LLM-Clients mit einheitlicher Schnittstelle:
//   await llm.chat(messages, toolSchemas) -> { content, toolCalls, historyEntry }
// Der Verlauf wird intern im OpenAI-Format geführt. Der Anthropic-Client übersetzt ihn.

export function createLLM(env = process.env) {
  const provider = (env.LLM_PROVIDER || 'openai').toLowerCase();
  if (provider === 'anthropic') {
    return new AnthropicLLM({
      apiKey: env.ANTHROPIC_API_KEY || env.LLM_API_KEY,
      model: env.LLM_MODEL || 'claude-haiku-5-5',
      temperature: optionalNumber(env.LLM_TEMPERATURE),
      baseUrl: env.ANTHROPIC_BASE_URL || 'https://api.anthropic.com',
      maxTokens: Number(env.LLM_MAX_TOKENS || 4096),
    });
  }
  return new OpenAICompatLLM({
    baseUrl: env.LLM_BASE_URL || 'http://localhost:11434/v1',
    apiKey: env.LLM_API_KEY || 'ollama',
    model: env.LLM_MODEL || 'qwen2.5:14b',
    temperature: optionalNumber(env.LLM_TEMPERATURE) ?? 0.3,
  });
}

function optionalNumber(v) {
  if (v === undefined || v === null || v === '') return undefined;
  const n = Number(v);
  return Number.isFinite(n) ? n : undefined;
}

// Manche Modelle lehnen einzelne Parameter (z. B. temperature) ab. Dann einmal ohne
// diesen Parameter wiederholen und ihn für alle weiteren Aufrufe weglassen.
async function postWithParamFallback(client, url, headers, body, timeoutMs) {
  try {
    return await postJson(url, headers, body, timeoutMs);
  } catch (err) {
    const rejected = ['temperature', 'top_p', 'tool_choice'].find(
      (p) => p in body && err.status === 400 && err.message.includes(p),
    );
    if (!rejected) throw err;
    console.warn(`[llm] Modell lehnt "${rejected}" ab – wird ab jetzt weggelassen.`);
    client.dropParams.add(rejected);
    const { [rejected]: _drop, ...rest } = body;
    return postJson(url, headers, rest, timeoutMs);
  }
}

function withoutDropped(client, body) {
  const out = {};
  for (const [k, v] of Object.entries(body)) if (v !== undefined && !client.dropParams.has(k)) out[k] = v;
  return out;
}

async function postJson(url, headers, body, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      method: 'POST',
      signal: controller.signal,
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      const err = new Error(`LLM-HTTP ${res.status}: ${(await res.text()).slice(0, 500)}`);
      err.status = res.status;
      throw err;
    }
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

// ---------------------------------------------------------------------------
// OpenAI-kompatibel: Ollama (/v1), OpenAI, vLLM, LM Studio, OpenRouter …
// ---------------------------------------------------------------------------
export class OpenAICompatLLM {
  constructor({ baseUrl, apiKey, model, temperature, timeoutMs = 120_000 }) {
    this.provider = 'openai';
    this.baseUrl = baseUrl.replace(/\/$/, '');
    this.apiKey = apiKey;
    this.model = model;
    this.temperature = temperature;
    this.timeoutMs = timeoutMs;
    this.dropParams = new Set();
  }

  async chat(messages, tools) {
    const data = await postWithParamFallback(
      this,
      `${this.baseUrl}/chat/completions`,
      { Authorization: `Bearer ${this.apiKey}` },
      withoutDropped(this, { model: this.model, messages, tools, tool_choice: 'auto', temperature: this.temperature }),
      this.timeoutMs,
    );
    const msg = data.choices?.[0]?.message;
    if (!msg) throw new Error('LLM-Antwort ohne message');
    return {
      ...normalizeMessage(msg),
      usage: { input: data.usage?.prompt_tokens ?? 0, output: data.usage?.completion_tokens ?? 0 },
    };
  }
}

// ---------------------------------------------------------------------------
// Anthropic Messages API (Claude)
// ---------------------------------------------------------------------------
export class AnthropicLLM {
  constructor({ apiKey, model, baseUrl = 'https://api.anthropic.com', maxTokens = 4096, temperature, timeoutMs = 120_000 }) {
    if (!apiKey) throw new Error('ANTHROPIC_API_KEY fehlt');
    this.provider = 'anthropic';
    this.apiKey = apiKey;
    this.model = model;
    this.baseUrl = baseUrl.replace(/\/$/, '');
    this.maxTokens = maxTokens;
    this.temperature = temperature; // undefined = Standard des Modells
    this.timeoutMs = timeoutMs;
    this.dropParams = new Set();
  }

  async chat(messages, tools) {
    const { system, messages: converted } = toAnthropicMessages(messages);
    const anthropicTools = tools.map((t) => ({
      name: t.function.name,
      description: t.function.description,
      input_schema: t.function.parameters,
    }));
    // Prompt-Caching: System-Prompt + Tool-Definitionen ändern sich nie -> günstiger
    if (anthropicTools.length) anthropicTools[anthropicTools.length - 1].cache_control = { type: 'ephemeral' };

    const data = await postWithParamFallback(
      this,
      `${this.baseUrl}/v1/messages`,
      { 'x-api-key': this.apiKey, 'anthropic-version': '2023-06-01' },
      withoutDropped(this, {
        model: this.model,
        max_tokens: this.maxTokens,
        temperature: this.temperature,
        system: [{ type: 'text', text: system, cache_control: { type: 'ephemeral' } }],
        messages: converted,
        tools: anthropicTools,
      }),
      this.timeoutMs,
    );
    return fromAnthropicResponse(data);
  }
}

// OpenAI-Verlauf -> Anthropic-Format (system separat, tool_use/tool_result-Blöcke,
// aufeinanderfolgende Nachrichten derselben Rolle werden zusammengeführt).
export function toAnthropicMessages(messages) {
  let system = '';
  const out = [];
  const push = (role, blocks) => {
    const last = out[out.length - 1];
    if (last && last.role === role) last.content.push(...blocks);
    else out.push({ role, content: blocks });
  };

  for (const m of messages) {
    if (m.role === 'system') {
      system += (system ? '\n\n' : '') + m.content;
    } else if (m.role === 'user') {
      push('user', [{ type: 'text', text: m.content }]);
    } else if (m.role === 'assistant') {
      const blocks = [];
      if (m.content) blocks.push({ type: 'text', text: m.content });
      for (const tc of m.tool_calls || []) {
        blocks.push({ type: 'tool_use', id: tc.id, name: tc.function.name, input: parseArgs(tc.function.arguments) });
      }
      if (!blocks.length) blocks.push({ type: 'text', text: '…' });
      push('assistant', blocks);
    } else if (m.role === 'tool') {
      push('user', [{ type: 'tool_result', tool_use_id: m.tool_call_id, content: String(m.content) }]);
    }
  }
  return { system, messages: out };
}

export function fromAnthropicResponse(data) {
  const blocks = data.content || [];
  const text = blocks.filter((b) => b.type === 'text').map((b) => b.text).join('\n').trim();
  const toolCalls = blocks
    .filter((b) => b.type === 'tool_use')
    .map((b) => ({ id: b.id, function: { name: b.name, arguments: b.input || {} } }));
  const u = data.usage || {};
  return {
    ...normalizeMessage({ content: text, tool_calls: toolCalls }),
    usage: {
      input: (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0),
      output: u.output_tokens ?? 0,
      cacheRead: u.cache_read_input_tokens ?? 0,
    },
  };
}

// ---------------------------------------------------------------------------
// Gemeinsame Hilfsfunktionen
// ---------------------------------------------------------------------------
export function normalizeMessage(msg) {
  const toolCalls = (msg.tool_calls || []).map((tc, i) => ({
    id: tc.id || `call_${Date.now()}_${i}`,
    name: tc.function?.name,
    args: parseArgs(tc.function?.arguments),
  }));
  return {
    content: msg.content || '',
    toolCalls,
    historyEntry: {
      role: 'assistant',
      content: msg.content || '',
      ...(toolCalls.length
        ? {
            tool_calls: toolCalls.map((tc) => ({
              id: tc.id,
              type: 'function',
              function: { name: tc.name, arguments: JSON.stringify(tc.args) },
            })),
          }
        : {}),
    },
  };
}

export function parseArgs(raw) {
  if (raw == null || raw === '') return {};
  if (typeof raw === 'object') return raw;
  try {
    return JSON.parse(raw);
  } catch {
    try {
      return JSON.parse(raw.replace(/'/g, '"'));
    } catch {
      return {};
    }
  }
}
