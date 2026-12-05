// Führt vom LLM geschriebenen Mineflayer-Code aus ("Code als Aktion").
//
// WICHTIG: node:vm ist KEINE Sicherheitsgrenze. Der Code kann theoretisch aus dem
// Kontext ausbrechen und hat dann die Rechte des Node-Prozesses. Deshalb läuft der
// Agent nur im abgeschotteten Docker-Container (siehe docker-compose.yml).
// vm dient hier nur für saubere Globals, Zeitlimits und Abbruch.

import vm from 'node:vm';
import { Vec3 } from 'vec3';
import pathfinderPkg from 'mineflayer-pathfinder';

const { goals, Movements } = pathfinderPkg;

class AbortError extends Error {
  constructor() {
    super('Programm abgebrochen (Zeitlimit oder Stop)');
    this.name = 'AbortError';
  }
}

function fmt(v) {
  if (typeof v === 'string') return v;
  try {
    return JSON.stringify(v, (k, val) => (typeof val === 'bigint' ? String(val) : val));
  } catch {
    return String(v);
  }
}

// Bot-Proxy: wirft nach einem Abbruch bei jedem Zugriff, damit hängengebliebene
// Schleifen eines alten Programms nicht weiter den Bot steuern.
function guard(target, state) {
  return new Proxy(target, {
    get(t, prop) {
      if (state.aborted) throw new AbortError();
      const v = Reflect.get(t, prop);
      return typeof v === 'function' ? v.bind(t) : v;
    },
  });
}

export class CodeRunner {
  constructor(bot, { mcData, skillStore, stateStore, actions = {}, timeoutMs = 120_000, maxOutput = 3500 }) {
    this.bot = bot;
    this.mcData = mcData;
    this.skillStore = skillStore;
    this.stateStore = stateStore;
    this.actions = actions; // { toolName: async (args) => string }
    this.timeoutMs = timeoutMs;
    this.maxOutput = maxOutput;
    this.current = null;
  }

  abort() {
    if (this.current) this.current.aborted = true;
  }

  buildContext(state, logs) {
    const log = (...a) => {
      if (logs.length < 300) logs.push(a.map(fmt).join(' '));
    };
    const sleep = (ms) =>
      new Promise((resolve, reject) => {
        if (state.aborted) return reject(new AbortError());
        setTimeout(() => (state.aborted ? reject(new AbortError()) : resolve()), Math.max(0, Number(ms) || 0));
      });

    const actions = {};
    for (const [name, fn] of Object.entries(this.actions)) {
      actions[name] = async (args = {}) => {
        if (state.aborted) throw new AbortError();
        const out = await fn(args);
        log(`[${name}] ${out}`);
        return out;
      };
    }

    const memory = {
      get: (k) => this.stateStore?.getNote(k) ?? null,
      set: (k, v) => this.stateStore?.setNote(k, typeof v === 'string' ? v : fmt(v)),
      all: () => ({ ...(this.stateStore?.data.notes ?? {}) }),
    };

    const context = vm.createContext({
      bot: guard(this.bot, state),
      mcData: this.mcData,
      Vec3,
      vec3: (x, y, z) => new Vec3(x, y, z),
      goals,
      Movements,
      actions,
      memory,
      log,
      sleep,
      console: { log, info: log, warn: log, error: log },
      skills: {},
      setTimeout,
      clearTimeout,
    });

    // Gespeicherte Skills im selben Kontext als Funktionen bereitstellen
    for (const s of this.skillStore?.list() ?? []) {
      try {
        const fn = new vm.Script(`(async function ${s.name}(args = {}) {\n${s.code}\n})`, {
          filename: `skill:${s.name}`,
        }).runInContext(context);
        context.skills[s.name] = async (args) => {
          try {
            const r = await fn(args);
            this.skillStore.recordUse(s.name, true);
            return r;
          } catch (err) {
            this.skillStore.recordUse(s.name, false);
            throw err;
          }
        };
      } catch (err) {
        log(`Skill ${s.name} defekt: ${err.message}`);
      }
    }
    return context;
  }

  async run(code, { timeoutMs = this.timeoutMs } = {}) {
    this.abort(); // altes Programm sicher beenden
    const state = { aborted: false };
    this.current = state;
    const logs = [];
    const started = Date.now();
    let result;
    let error = null;

    try {
      const context = this.buildContext(state, logs);
      const script = new vm.Script(`(async () => {\n${code}\n})()`, { filename: 'llm-code.js' });
      // timeout begrenzt den synchronen Teil (Endlosschleifen ohne await)
      const promise = script.runInContext(context, { timeout: 5000 });
      let timer;
      result = await Promise.race([
        promise,
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error(`Zeitlimit ${Math.round(timeoutMs / 1000)}s überschritten`)), timeoutMs);
        }),
      ]).finally(() => clearTimeout(timer));
    } catch (err) {
      error = err;
    } finally {
      state.aborted = true;
      if (this.current === state) this.current = null;
      // Bewegung beenden, egal wie das Programm endete
      try {
        this.bot.pathfinder?.setGoal(null);
        this.bot.clearControlStates?.();
      } catch {
        /* egal */
      }
    }

    const secs = ((Date.now() - started) / 1000).toFixed(1);
    let out = error
      ? `FEHLER nach ${secs}s: ${error.message}${codeLine(error)}`
      : `OK nach ${secs}s. Rückgabe: ${result === undefined ? '(nichts)' : fmt(result)}`;
    if (logs.length) out += `\nLog:\n${logs.join('\n')}`;
    if (out.length > this.maxOutput) out = `${out.slice(0, this.maxOutput)}\n… (gekürzt)`;
    return { ok: !error, output: out };
  }
}

// Zeilennummer im LLM-Code aus dem Stacktrace ziehen (minus Wrapper-Zeile)
function codeLine(err) {
  const m = String(err?.stack || '').match(/(llm-code\.js|skill:\w+):(\d+)/);
  if (!m) return '';
  const line = m[1] === 'llm-code.js' ? Number(m[2]) - 1 : Number(m[2]) - 1;
  return ` (in ${m[1] === 'llm-code.js' ? 'deinem Code' : m[1]}, Zeile ${line})`;
}
