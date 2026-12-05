// Dauerhafter Zustand auf der Platte: Skills, Meilensteine, Notizen, Tode, Journal.
// Überlebt Tode, Reconnects und Neustarts des Containers (Volume auf DATA_DIR).

import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

function writeJsonAtomic(file, data) {
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
  fs.renameSync(tmp, file);
}

// ---------------------------------------------------------------------------
// Skill-Bibliothek: vom LLM geschriebene, wiederverwendbare JS-Funktionen
// ---------------------------------------------------------------------------
export class SkillStore {
  constructor(dir) {
    this.dir = path.join(dir, 'skills');
    fs.mkdirSync(this.dir, { recursive: true });
  }

  static validName(name) {
    return /^[a-zA-Z_][a-zA-Z0-9_]{1,40}$/.test(name || '');
  }

  list() {
    return fs
      .readdirSync(this.dir)
      .filter((f) => f.endsWith('.json'))
      .map((f) => readJson(path.join(this.dir, f), null))
      .filter(Boolean)
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  get(name) {
    return readJson(path.join(this.dir, `${name}.json`), null);
  }

  save({ name, description, code }) {
    if (!SkillStore.validName(name)) throw new Error('Ungültiger Name (nur Buchstaben, Ziffern, _; 2–41 Zeichen)');
    if (!description || !code) throw new Error('description und code sind Pflicht');
    // Syntaxprüfung, bevor etwas gespeichert wird
    new vm.Script(`(async function (args = {}) {\n${code}\n})`, { filename: `skill:${name}` });
    const old = this.get(name);
    const skill = {
      name,
      description: String(description).slice(0, 300),
      code: String(code),
      created: old?.created ?? new Date().toISOString(),
      updated: new Date().toISOString(),
      version: (old?.version ?? 0) + 1,
      uses: old?.uses ?? 0,
      failures: old?.failures ?? 0,
    };
    writeJsonAtomic(path.join(this.dir, `${name}.json`), skill);
    return skill;
  }

  recordUse(name, ok) {
    const s = this.get(name);
    if (!s) return;
    s.uses += 1;
    if (!ok) s.failures += 1;
    writeJsonAtomic(path.join(this.dir, `${name}.json`), s);
  }

  delete(name) {
    if (!SkillStore.validName(name)) return false;
    const f = path.join(this.dir, `${name}.json`);
    if (!fs.existsSync(f)) return false;
    fs.unlinkSync(f);
    return true;
  }

  // Kurzfassung für den Prompt
  summary() {
    const skills = this.list();
    if (!skills.length) return 'noch keine';
    return skills.map((s) => `- skills.${s.name}(args): ${s.description} [${s.uses}x benutzt, ${s.failures} Fehler]`).join('\n');
  }
}

// ---------------------------------------------------------------------------
// Spielstand: Meilensteine, Notizen, Tode, Journal, Token-Verbrauch
// ---------------------------------------------------------------------------
export class StateStore {
  constructor(dir) {
    fs.mkdirSync(dir, { recursive: true });
    this.file = path.join(dir, 'state.json');
    this.data = {
      milestones: {}, // id -> ISO-Zeit des Erreichens
      notes: {}, // frei vom LLM gesetzte Notizen (Basis, Portal, Festung …)
      deaths: [],
      journal: [],
      usage: { calls: 0, input: 0, output: 0 },
      ...readJson(this.file, {}),
    };
  }

  save() {
    writeJsonAtomic(this.file, this.data);
  }

  setNote(key, value) {
    const k = String(key).slice(0, 60);
    if (value === null || value === undefined || value === '') delete this.data.notes[k];
    else this.data.notes[k] = String(value).slice(0, 300);
    this.save();
  }

  getNote(key) {
    return this.data.notes[String(key)] ?? null;
  }

  addJournal(entry) {
    this.data.journal.push({ time: new Date().toISOString(), text: String(entry).slice(0, 240) });
    if (this.data.journal.length > 200) this.data.journal = this.data.journal.slice(-200);
    this.save();
  }

  recentJournal(n = 8) {
    return this.data.journal.slice(-n).map((j) => j.text);
  }

  addDeath(d) {
    this.data.deaths.push({ time: new Date().toISOString(), ...d });
    if (this.data.deaths.length > 100) this.data.deaths = this.data.deaths.slice(-100);
    this.save();
  }

  addUsage({ input = 0, output = 0 }) {
    const u = this.data.usage;
    u.calls += 1;
    u.input += input;
    u.output += output;
    // nicht bei jedem Aufruf auf die Platte – alle 5 Aufrufe reicht
    if (u.calls % 5 === 0) this.save();
  }
}
