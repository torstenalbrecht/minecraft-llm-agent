// Die Denkschleife: Beobachten -> LLM entscheidet -> Tool/Code ausführen -> Ergebnis zurück -> ...

import { EventEmitter } from 'node:events';
import { toolSchemas, toolsByName } from './tools.js';
import { observe as defaultObserve } from './perception.js';

export const SYSTEM_PROMPT = `Du bist ein erfahrener Minecraft-Spieler (Java Edition) und steuerst einen Bot über Werkzeuge.
Du siehst die Welt nur über Text-Beobachtungen und handelst nur über Tool-Calls.

## Grundregeln
- Arbeite in kleinen, überprüfbaren Schritten. Prüfe nach jedem Schritt das Ergebnis.
- Nutze exakte Minecraft-IDs (oak_log, cobblestone, raw_iron, iron_ingot, deepslate_iron_ore …).
- 3x3-Rezepte brauchen eine Werkbank in der Nähe. Stein braucht eine Spitzhacke, Eisen mind. Stein-, Diamant/Obsidian mind. Eisen- bzw. Diamantspitzhacke.
- Überleben geht vor: Iss bei Hunger < 14. Bei Gesundheit < 8 Gefahr meiden. Nachts Unterschlupf bauen oder kämpfen (Schwert). Nie senkrecht nach unten graben. Lava meiden.
- Wichtige Orte (Basis, Werkbank, Portal, Festung) mit remember speichern.
- Rufe "done" auf, wenn der Auftrag erledigt ist oder du nach mehreren Ansätzen feststeckst.

## Feste Werkzeuge vs. eigener Code
Für einfache Dinge die festen Werkzeuge nutzen (collect_block, craft, smelt, place_block, go_to …).
Für alles andere schreibst du Code mit run_code, z. B. Treppen graben, Branch-Mining, Eimer füllen, Portal bauen, Enderauge werfen, gezielt kämpfen, Blöcke an exakten Koordinaten setzen.

In run_code verfügbar (Rumpf einer async-Funktion, await erlaubt, mit return gibst du einen Wert zurück):
- bot: der Mineflayer-Bot (bot.dig, bot.placeBlock, bot.equip, bot.activateItem, bot.activateBlock, bot.lookAt, bot.attack, bot.blockAt, bot.findBlock(s), bot.inventory, bot.entities, bot.nearestEntity, bot.pathfinder.goto, bot.collectBlock.collect, bot.setControlState …)
- goals: GoalNear(x,y,z,r), GoalBlock(x,y,z), GoalXZ(x,z), GoalY(y), GoalGetToBlock(x,y,z), GoalFollow(entity,r)
- Vec3 bzw. vec3(x,y,z), mcData (minecraft-data, z. B. mcData.blocksByName.iron_ore.id)
- actions.<werkzeug>(args): alle festen Werkzeuge als Funktion, z. B. await actions.collect_block({name:'iron_ore', count:3}); await actions.smelt({item:'raw_iron', count:3}); await actions.craft({item:'iron_pickaxe'})
- skills.<name>(args): deine gespeicherten Fähigkeiten
- memory.get(key) / memory.set(key, value) / memory.all(): dauerhafte Notizen
- log(...): Ausgaben, die du danach liest. sleep(ms).
Regeln für Code: kurz halten (unter ~60 Zeilen), Zwischenstände mit log() ausgeben, Schleifen mit Obergrenze, Fehler mit try/catch abfangen und loggen. Zeitlimit standardmäßig 120 s (timeout_seconds bis 600).
Wenn ein Programm zuverlässig funktioniert hat und wiederverwendbar ist: mit save_skill speichern (allgemein formulieren, Parameter über args). Vorhandene Skills zuerst benutzen statt neu zu schreiben. Hat ein Skill Fehler, verbessere ihn und speichere ihn unter demselben Namen neu.`;

export class Agent extends EventEmitter {
  constructor(
    bot,
    llm,
    {
      mcData,
      maxSteps = 25,
      observe = defaultObserve,
      log = console.log,
      runner = null,
      skillStore = null,
      stateStore = null,
      maxTotalTokens = 0, // 0 = unbegrenzt
      maxMessages = 60,
      keepMessages = 36,
    } = {},
  ) {
    super();
    Object.assign(this, { bot, llm, mcData, maxSteps, observe, log, runner, skillStore, stateStore, maxTotalTokens, maxMessages, keepMessages });
    this.busy = false;
    this.cancelled = false;
    this.journal = []; // Fallback ohne StateStore
    this.lastActivity = Date.now();
    this.task = null;
    this.step = 0;
  }

  // Ereignis für Konsole + Dashboard
  emitEvent(type, text, extra = {}) {
    if (type !== 'tool_start') this.log(`[${type}] ${text}`);
    this.emit('event', { type, text, time: Date.now(), ...extra });
  }

  cancel() {
    if (this.busy) this.cancelled = true;
    this.runner?.abort();
    this.bot.pathfinder?.setGoal(null);
    this.bot.clearControlStates?.();
  }

  usedTokens() {
    const u = this.stateStore?.data.usage;
    return u ? u.input + u.output : 0;
  }

  budgetExceeded() {
    return this.maxTotalTokens > 0 && this.usedTokens() >= this.maxTotalTokens;
  }

  recentJournal() {
    return this.stateStore ? this.stateStore.recentJournal(8) : this.journal.slice(-8);
  }

  contextBlock() {
    const parts = [];
    const journal = this.recentJournal();
    if (journal.length) parts.push(`Bisherige Aufträge:\n- ${journal.join('\n- ')}`);
    const notes = Object.entries(this.stateStore?.data.notes ?? {});
    if (notes.length) parts.push(`Deine Notizen:\n${notes.map(([k, v]) => `- ${k}: ${v}`).join('\n')}`);
    if (this.skillStore) parts.push(`Deine gespeicherten Skills:\n${this.skillStore.summary()}`);
    return parts.join('\n\n');
  }

  // Alte Schritte ausblenden, damit der Kontext (und die Kosten) nicht endlos wachsen.
  // Geschnitten wird immer vor einer user-Nachricht, damit kein tool_result ohne tool_call übrig bleibt.
  trim(messages) {
    if (messages.length <= this.maxMessages) return;
    let cut = messages.length - this.keepMessages;
    while (cut < messages.length && messages[cut].role !== 'user') cut++;
    if (cut >= messages.length || cut <= 2) return;
    const dropped = cut - 2;
    messages.splice(2, dropped, {
      role: 'user',
      content: `(${dropped} ältere Nachrichten dieses Auftrags wurden ausgeblendet. Wichtiges steht in deinen Notizen.)`,
    });
  }

  async run(task, { from = 'System' } = {}) {
    if (this.busy) {
      this.cancel();
      while (this.busy) await new Promise((r) => setTimeout(r, 100));
    }
    if (this.budgetExceeded()) {
      const summary = `Token-Budget erreicht (${this.usedTokens()} von ${this.maxTotalTokens}). MAX_TOTAL_TOKENS erhöhen oder data/state.json zurücksetzen.`;
      this.emitEvent('error', summary);
      return { success: false, summary, budget: true };
    }
    this.busy = true;
    this.cancelled = false;
    this.task = { text: task, from, started: Date.now() };
    this.step = 0;
    this.emitEvent('task', `Auftrag von ${from}: ${task}`);

    const messages = [
      { role: 'system', content: SYSTEM_PROMPT },
      {
        role: 'user',
        content: [this.contextBlock(), `Auftrag von ${from}:\n${task}`, `Aktueller Zustand:\n${this.observe(this.bot)}`]
          .filter(Boolean)
          .join('\n\n'),
      },
    ];

    let result = null;
    try {
      for (let step = 1; step <= this.maxSteps && !this.cancelled; step++) {
        this.step = step;
        if (this.budgetExceeded()) {
          result = { success: false, summary: 'Token-Budget während des Auftrags erreicht.', budget: true };
          break;
        }
        this.trim(messages);
        const reply = await this.llm.chat(messages, toolSchemas);
        if (reply.usage) this.stateStore?.addUsage(reply.usage);
        messages.push(reply.historyEntry);
        if (reply.content) this.emitEvent('thought', reply.content.slice(0, 1500), { step });

        if (!reply.toolCalls.length) {
          if (reply.content) this.bot.chat(reply.content.slice(0, 250));
          result = { success: true, summary: reply.content || 'Ohne weitere Aktion beendet.' };
          break;
        }

        for (const call of reply.toolCalls) {
          if (this.cancelled) {
            messages.push({ role: 'tool', tool_call_id: call.id, name: call.name, content: 'Abgebrochen.' });
            continue;
          }
          this.emitEvent('tool_start', call.name, { step, tool: call.name, args: call.args });
          const output = await this.execute(call);
          this.emitEvent('tool', describeCall(call), {
            step,
            tool: call.name,
            args: call.args,
            code: call.name === 'run_code' || call.name === 'save_skill' ? String(call.args.code || '').slice(0, 4000) : undefined,
            result: output.slice(0, 2500),
          });
          messages.push({ role: 'tool', tool_call_id: call.id, name: call.name, content: output });
          if (call.name === 'done') result = { success: !!call.args.success, summary: call.args.summary || output };
        }
        if (result) break;

        messages.push({ role: 'user', content: `Schritt ${step}/${this.maxSteps}. Zustand jetzt:\n${this.observe(this.bot)}` });
      }
    } catch (err) {
      this.emitEvent('error', err.message);
      result = { success: false, summary: `Fehler: ${err.message}` };
    } finally {
      this.busy = false;
      this.task = null;
      this.lastActivity = Date.now();
      this.stateStore?.save();
    }

    if (!result) {
      result = this.cancelled
        ? { success: false, summary: 'Abgebrochen.' }
        : { success: false, summary: `Schrittlimit (${this.maxSteps}) erreicht.` };
    }
    const entry = `${task.split('\n')[0].slice(0, 90)} -> ${result.success ? 'ok' : 'nicht ok'}: ${result.summary}`;
    if (this.stateStore) this.stateStore.addJournal(entry);
    else this.journal.push(entry.slice(0, 200));
    this.emitEvent('done', result.summary, { success: result.success });
    return result;
  }

  async execute(call) {
    const tool = toolsByName[call.name];
    if (!tool) return `Unbekanntes Tool "${call.name}".`;
    try {
      const out = await tool.run(this.bot, call.args || {}, {
        mcData: this.mcData,
        observe: this.observe,
        runner: this.runner,
        skillStore: this.skillStore,
        stateStore: this.stateStore,
      });
      return String(out);
    } catch (err) {
      return `Fehler bei ${call.name}: ${err.message}`;
    }
  }
}

function describeCall(call) {
  if (call.name === 'run_code') return `run_code (${String(call.args.code || '').split('\n').length} Zeilen)`;
  if (call.name === 'save_skill') return `save_skill ${call.args.name}: ${call.args.description || ''}`;
  return `${call.name}(${JSON.stringify(call.args)})`;
}
