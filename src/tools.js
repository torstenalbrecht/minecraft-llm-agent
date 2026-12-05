// Fähigkeiten ("Skills"), die das LLM per Tool-Call auslösen kann.
// Jede Funktion gibt einen kurzen Ergebnistext zurück, den das LLM wieder liest.

import pathfinderPkg from 'mineflayer-pathfinder';
import { Vec3 } from 'vec3';

const { goals } = pathfinderPkg;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function withTimeout(promise, ms, label) {
  let t;
  return Promise.race([
    promise,
    new Promise((_, rej) => {
      t = setTimeout(() => rej(new Error(`${label}: Zeitüberschreitung nach ${ms / 1000}s`)), ms);
    }),
  ]).finally(() => clearTimeout(t));
}

// Löst ungenaue Namen auf: "log" -> alle *_log, "holz" ist Sache des LLM.
function resolveBlockIds(mcData, name) {
  const n = name.toLowerCase().trim().replace(/^minecraft:/, '').replace(/\s+/g, '_');
  if (mcData.blocksByName[n]) return [mcData.blocksByName[n].id];
  const fuzzy = Object.values(mcData.blocksByName).filter((b) => b.name.endsWith(`_${n}`) || b.name.includes(n));
  return fuzzy.map((b) => b.id);
}

function resolveItem(mcData, name) {
  const n = name.toLowerCase().trim().replace(/^minecraft:/, '').replace(/\s+/g, '_');
  return mcData.itemsByName[n] || null;
}

function findInventoryItem(bot, name) {
  const n = name.toLowerCase().trim().replace(/^minecraft:/, '').replace(/\s+/g, '_');
  const items = bot.inventory.items();
  return items.find((i) => i.name === n) || items.find((i) => i.name.includes(n)) || null;
}

function findEntity(bot, name) {
  const n = name.toLowerCase();
  const pos = bot.entity.position;
  return (
    Object.values(bot.entities)
      .filter((e) => e !== bot.entity && e.position)
      .filter((e) => (e.username || e.name || '').toLowerCase() === n || (e.username || e.name || '').toLowerCase().includes(n))
      .sort((a, b) => a.position.distanceTo(pos) - b.position.distanceTo(pos))[0] || null
  );
}

export const tools = [
  {
    name: 'go_to',
    description: 'Läuft zu einer Koordinate (Pathfinding, inkl. Springen/Graben falls nötig).',
    parameters: {
      type: 'object',
      properties: { x: { type: 'number' }, y: { type: 'number' }, z: { type: 'number' } },
      required: ['x', 'y', 'z'],
    },
    async run(bot, { x, y, z }) {
      await withTimeout(bot.pathfinder.goto(new goals.GoalNear(x, y, z, 1)), 60_000, 'go_to');
      return `Angekommen bei ${Math.floor(x)}, ${Math.floor(y)}, ${Math.floor(z)}.`;
    },
  },
  {
    name: 'go_to_entity',
    description: 'Läuft zu einem Spieler oder Mob (Name, z. B. "Steve", "cow").',
    parameters: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] },
    async run(bot, { name }) {
      const e = findEntity(bot, name);
      if (!e) return `Keine Entity "${name}" in Sichtweite.`;
      await withTimeout(bot.pathfinder.goto(new goals.GoalNear(e.position.x, e.position.y, e.position.z, 2)), 60_000, 'go_to_entity');
      return `Bin bei ${e.username || e.name}.`;
    },
  },
  {
    name: 'follow_player',
    description: 'Folgt einem Spieler dauerhaft (bis stop aufgerufen wird). Kehrt sofort zurück.',
    parameters: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] },
    async run(bot, { name }) {
      const p = bot.players[name]?.entity || findEntity(bot, name);
      if (!p) return `Spieler "${name}" nicht in Sichtweite.`;
      bot.pathfinder.setGoal(new goals.GoalFollow(p, 2), true);
      return `Folge jetzt ${name}.`;
    },
  },
  {
    name: 'collect_block',
    description:
      'Baut Blöcke eines Typs in der Nähe ab und sammelt die Drops ein. Name z. B. "oak_log", "log" (jedes Holz), "stone", "coal_ore", "dirt".',
    parameters: {
      type: 'object',
      properties: { name: { type: 'string' }, count: { type: 'integer', minimum: 1, maximum: 64 } },
      required: ['name'],
    },
    async run(bot, { name, count = 1 }, ctx) {
      const ids = resolveBlockIds(ctx.mcData, name);
      if (!ids.length) return `Unbekannter Blocktyp "${name}".`;
      const positions = bot.findBlocks({ matching: ids, maxDistance: 64, count });
      if (!positions.length) return `Kein "${name}" im Umkreis von 64 Blöcken gefunden. Erkunde woanders.`;
      const targets = positions.map((p) => bot.blockAt(p)).filter(Boolean);
      const before = bot.inventory.items().reduce((s, i) => s + i.count, 0);
      try {
        await withTimeout(bot.collectBlock.collect(targets, { ignoreNoPath: true }), 30_000 + 15_000 * targets.length, 'collect_block');
      } catch (err) {
        const after = bot.inventory.items().reduce((s, i) => s + i.count, 0);
        return `Teilweise fehlgeschlagen (${err.message}). Inventar +${after - before} Items.`;
      }
      const after = bot.inventory.items().reduce((s, i) => s + i.count, 0);
      return `${targets.length} Block/Blöcke "${name}" abgebaut. Inventar +${after - before} Items.`;
    },
  },
  {
    name: 'craft',
    description:
      'Craftet ein Item (z. B. "oak_planks", "stick", "crafting_table", "wooden_pickaxe", "furnace"). count = gewünschte Anzahl Durchläufe des Rezepts. Nutzt eine Werkbank in der Nähe, falls nötig.',
    parameters: {
      type: 'object',
      properties: { item: { type: 'string' }, count: { type: 'integer', minimum: 1, maximum: 64 } },
      required: ['item'],
    },
    async run(bot, { item, count = 1 }, ctx) {
      const it = resolveItem(ctx.mcData, item);
      if (!it) return `Unbekanntes Item "${item}".`;
      const tableId = ctx.mcData.blocksByName.crafting_table.id;
      const table = bot.findBlock({ matching: tableId, maxDistance: 32 });

      let recipe = bot.recipesFor(it.id, null, 1, null)[0];
      let useTable = null;
      if (!recipe && table) {
        recipe = bot.recipesFor(it.id, null, 1, table)[0];
        useTable = recipe ? table : null;
      }
      if (!recipe) {
        const all = bot.recipesAll(it.id, null, true);
        if (!all.length) return `"${item}" ist nicht craftbar.`;
        const needs = summarizeRecipe(ctx.mcData, all[0]);
        const tableHint = all[0].requiresTable && !table ? ' Braucht eine Werkbank (crafting_table) – keine in der Nähe.' : '';
        return `Zutaten fehlen für "${item}". Ein Rezept braucht: ${needs}.${tableHint}`;
      }
      if (useTable && bot.entity.position.distanceTo(useTable.position) > 4) {
        await withTimeout(bot.pathfinder.goto(new goals.GoalNear(useTable.position.x, useTable.position.y, useTable.position.z, 2)), 30_000, 'zur Werkbank');
      }
      // So oft wie möglich, höchstens count
      let crafted = 0;
      for (let i = 0; i < count; i++) {
        const r = bot.recipesFor(it.id, null, 1, useTable)[0];
        if (!r) break;
        await bot.craft(r, 1, useTable);
        crafted++;
      }
      return `${crafted}x Rezept für "${it.name}" ausgeführt.`;
    },
  },
  {
    name: 'place_block',
    description: 'Platziert einen Block aus dem Inventar direkt neben dem Bot (z. B. crafting_table, furnace, torch, dirt).',
    parameters: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] },
    async run(bot, { name }) {
      const item = findInventoryItem(bot, name);
      if (!item) return `"${name}" nicht im Inventar.`;
      await bot.equip(item, 'hand');
      const base = bot.entity.position.floored();
      const offsets = [
        [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1],
        [1, 0, 1], [-1, 0, -1], [1, 0, -1], [-1, 0, 1],
        [2, 0, 0], [0, 0, 2], [-2, 0, 0], [0, 0, -2],
      ];
      for (const [dx, , dz] of offsets) {
        for (const dy of [0, -1, 1]) {
          const target = base.offset(dx, dy, dz);
          const targetBlock = bot.blockAt(target);
          const below = bot.blockAt(target.offset(0, -1, 0));
          if (targetBlock?.name === 'air' && below && below.boundingBox === 'block') {
            try {
              await bot.placeBlock(below, new Vec3(0, 1, 0));
              return `"${item.name}" platziert bei ${target.x}, ${target.y}, ${target.z}.`;
            } catch {
              /* nächste Position probieren */
            }
          }
        }
      }
      return `Kein geeigneter Platz für "${item.name}" gefunden.`;
    },
  },
  {
    name: 'equip',
    description: 'Nimmt ein Item in die Hand (Werkzeug, Waffe) oder zieht Rüstung an.',
    parameters: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] },
    async run(bot, { name }) {
      const item = findInventoryItem(bot, name);
      if (!item) return `"${name}" nicht im Inventar.`;
      let dest = 'hand';
      if (/_helmet$/.test(item.name)) dest = 'head';
      else if (/_chestplate$/.test(item.name)) dest = 'torso';
      else if (/_leggings$/.test(item.name)) dest = 'legs';
      else if (/_boots$/.test(item.name)) dest = 'feet';
      else if (item.name === 'shield') dest = 'off-hand';
      await bot.equip(item, dest);
      return `${item.name} ausgerüstet (${dest}).`;
    },
  },
  {
    name: 'attack',
    description: 'Greift die nächste Entity mit diesem Namen an (z. B. "zombie", "cow", "spider"), bis sie tot oder weg ist.',
    parameters: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] },
    async run(bot, { name }) {
      const target = findEntity(bot, name);
      if (!target) return `Keine Entity "${name}" in der Nähe.`;
      const start = Date.now();
      let hits = 0;
      while (target.isValid && Date.now() - start < 30_000) {
        const d = bot.entity.position.distanceTo(target.position);
        if (d > 3) {
          bot.pathfinder.setGoal(new goals.GoalFollow(target, 1.5), true);
        } else {
          await bot.lookAt(target.position.offset(0, target.height * 0.8, 0));
          bot.attack(target);
          hits++;
        }
        await sleep(650);
      }
      bot.pathfinder.setGoal(null);
      return target.isValid ? `Nach ${hits} Treffern abgebrochen, "${name}" lebt noch.` : `"${name}" besiegt (${hits} Treffer).`;
    },
  },
  {
    name: 'eat',
    description: 'Isst das beste verfügbare Essen aus dem Inventar.',
    parameters: { type: 'object', properties: {} },
    async run(bot, _args, ctx) {
      return eatBest(bot, ctx.mcData);
    },
  },
  {
    name: 'look_around',
    description: 'Liefert eine aktuelle Beschreibung der Umgebung, des Inventars und des Zustands.',
    parameters: { type: 'object', properties: {} },
    async run(bot, _args, ctx) {
      return ctx.observe(bot);
    },
  },
  {
    name: 'explore',
    description: 'Läuft ein Stück in eine Richtung, um neue Gegenden/Ressourcen zu finden.',
    parameters: {
      type: 'object',
      properties: {
        direction: { type: 'string', enum: ['north', 'south', 'east', 'west'] },
        distance: { type: 'integer', minimum: 8, maximum: 100 },
      },
      required: ['direction'],
    },
    async run(bot, { direction, distance = 40 }) {
      const d = { north: [0, -1], south: [0, 1], east: [1, 0], west: [-1, 0] }[direction] || [1, 0];
      const p = bot.entity.position;
      const goal = new goals.GoalXZ(Math.floor(p.x + d[0] * distance), Math.floor(p.z + d[1] * distance));
      try {
        await withTimeout(bot.pathfinder.goto(goal), 60_000, 'explore');
      } catch (err) {
        return `Erkundung unterbrochen: ${err.message}. Jetzt bei ${bot.entity.position.floored()}.`;
      }
      return `Nach ${direction} gelaufen, jetzt bei ${bot.entity.position.floored()}.`;
    },
  },
  {
    name: 'smelt',
    description:
      'Schmilzt/brät Items im Ofen (z. B. raw_iron -> iron_ingot, raw_gold, sand -> glass, beef, oak_log -> charcoal). Nutzt einen Ofen in der Nähe oder platziert einen aus dem Inventar. Brennstoff wird automatisch gewählt (coal, charcoal, planks, log).',
    parameters: {
      type: 'object',
      properties: {
        item: { type: 'string', description: 'Eingabe-Item, z. B. raw_iron' },
        count: { type: 'integer', minimum: 1, maximum: 32 },
        fuel: { type: 'string', description: 'optional, z. B. coal' },
      },
      required: ['item'],
    },
    async run(bot, { item, count = 1, fuel }, ctx) {
      const input = findInventoryItem(bot, item);
      if (!input) return `"${item}" nicht im Inventar.`;
      const furnaceId = ctx.mcData.blocksByName.furnace.id;
      let block = bot.findBlock({ matching: furnaceId, maxDistance: 32 });
      if (!block) {
        if (!findInventoryItem(bot, 'furnace')) return 'Kein Ofen in der Nähe und keiner im Inventar (8 cobblestone -> furnace).';
        const placed = await toolsByName.place_block.run(bot, { name: 'furnace' }, ctx);
        block = bot.findBlock({ matching: furnaceId, maxDistance: 6 });
        if (!block) return `Ofen konnte nicht platziert werden: ${placed}`;
      }
      if (bot.entity.position.distanceTo(block.position) > 4) {
        await withTimeout(bot.pathfinder.goto(new goals.GoalNear(block.position.x, block.position.y, block.position.z, 2)), 30_000, 'zum Ofen');
      }
      const n = Math.min(count, input.count);
      // Brennwert in "Items pro Brennstoff"
      const FUEL = { coal: 8, charcoal: 8, coal_block: 80, blaze_rod: 12, lava_bucket: 100 };
      const fuelValue = (name) => FUEL[name] ?? (/_planks$|_log$|_wood$/.test(name) ? 1.5 : /stick/.test(name) ? 0.5 : 0);
      const fuelItem = fuel
        ? findInventoryItem(bot, fuel)
        : bot.inventory.items().filter((i) => fuelValue(i.name) > 0 && i.name !== input.name)
            .sort((a, b) => fuelValue(b.name) - fuelValue(a.name))[0];
      const furnace = await bot.openFurnace(block);
      try {
        const alreadyFuel = furnace.fuelItem();
        if (fuelItem) {
          const needed = Math.min(fuelItem.count, Math.ceil(n / fuelValue(fuelItem.name)));
          if (needed > 0) await furnace.putFuel(fuelItem.type, null, needed);
        } else if (!alreadyFuel) {
          return 'Kein Brennstoff im Inventar (coal, charcoal, planks, log).';
        }
        await furnace.putInput(input.type, null, n);
        const deadline = Date.now() + n * 10_500 + 8_000;
        let taken = 0;
        while (Date.now() < deadline && taken < n) {
          await sleep(1000);
          const out = furnace.outputItem();
          if (out && (out.count >= n - taken || !furnace.inputItem())) {
            const got = await furnace.takeOutput();
            taken += got?.count ?? out.count;
          }
        }
        return taken ? `${taken}x geschmolzen aus ${input.name}.` : 'Nichts fertig geworden – Brennstoff/Eingabe prüfen.';
      } finally {
        furnace.close();
      }
    },
  },
  {
    name: 'run_code',
    description:
      'Führt eigenen JavaScript-Code (Mineflayer) aus. Für alles, was die festen Werkzeuge nicht können, und für mehrere Schritte am Stück. API siehe Systemprompt. Zeitlimit standardmäßig 120 s.',
    parameters: {
      type: 'object',
      properties: {
        code: { type: 'string', description: 'Rumpf einer async-Funktion; await erlaubt; return liefert einen Wert zurück' },
        timeout_seconds: { type: 'integer', minimum: 5, maximum: 600 },
      },
      required: ['code'],
    },
    async run(_bot, { code, timeout_seconds }, ctx) {
      if (!ctx.runner) return 'Code-Ausführung ist deaktiviert.';
      const r = await ctx.runner.run(String(code || ''), timeout_seconds ? { timeoutMs: timeout_seconds * 1000 } : {});
      return r.output;
    },
  },
  {
    name: 'save_skill',
    description:
      'Speichert erprobten Code dauerhaft als Fähigkeit. Danach in run_code als await skills.<name>(args) aufrufbar – auch nach Neustarts. Nur Code speichern, der mindestens einmal funktioniert hat. Gleicher Name überschreibt (Verbesserung).',
    parameters: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'camelCase, z. B. mineIronOre' },
        description: { type: 'string', description: 'Was die Fähigkeit tut und welche args sie erwartet' },
        code: { type: 'string', description: 'Rumpf einer async function(args = {}) mit denselben Globals wie run_code' },
      },
      required: ['name', 'description', 'code'],
    },
    async run(_bot, args, ctx) {
      if (!ctx.skillStore) return 'Skill-Bibliothek ist deaktiviert.';
      try {
        const s = ctx.skillStore.save(args);
        return `Skill "${s.name}" gespeichert (Version ${s.version}).`;
      } catch (err) {
        return `Nicht gespeichert: ${err.message}`;
      }
    },
  },
  {
    name: 'remember',
    description:
      'Speichert eine dauerhafte Notiz (z. B. Basis, Werkbank, Portal, Festung, Gefahren). Wird bei jedem Auftrag wieder angezeigt. Leerer value löscht die Notiz.',
    parameters: {
      type: 'object',
      properties: { key: { type: 'string' }, value: { type: 'string' } },
      required: ['key', 'value'],
    },
    async run(_bot, { key, value }, ctx) {
      if (!ctx.stateStore) return 'Gedächtnis ist deaktiviert.';
      ctx.stateStore.setNote(key, value);
      return value ? `Gemerkt: ${key} = ${value}` : `Notiz ${key} gelöscht.`;
    },
  },
  {
    name: 'chat',
    description: 'Schreibt eine Nachricht in den Spiel-Chat.',
    parameters: { type: 'object', properties: { message: { type: 'string' } }, required: ['message'] },
    async run(bot, { message }) {
      bot.chat(String(message).slice(0, 250));
      return 'Gesendet.';
    },
  },
  {
    name: 'stop',
    description: 'Stoppt Bewegung und Folgen.',
    parameters: { type: 'object', properties: {} },
    async run(bot) {
      bot.pathfinder.setGoal(null);
      bot.clearControlStates();
      return 'Gestoppt.';
    },
  },
  {
    name: 'done',
    description: 'Beendet den aktuellen Auftrag. Immer aufrufen, wenn das Ziel erreicht ist oder nicht erreichbar ist.',
    parameters: {
      type: 'object',
      properties: {
        success: { type: 'boolean' },
        summary: { type: 'string', description: 'Kurze Zusammenfassung, was erreicht wurde.' },
      },
      required: ['success', 'summary'],
    },
    async run(_bot, { success, summary }) {
      return `${success ? 'ERFOLG' : 'ABGEBROCHEN'}: ${summary}`;
    },
  },
];

export const toolSchemas = tools.map((t) => ({
  type: 'function',
  function: { name: t.name, description: t.description, parameters: t.parameters },
}));

export const toolsByName = Object.fromEntries(tools.map((t) => [t.name, t]));

export async function eatBest(bot, mcData) {
  const foods = bot.inventory
    .items()
    .map((i) => ({ item: i, food: mcData.foodsByName?.[i.name] }))
    .filter((f) => f.food && !['rotten_flesh', 'spider_eye', 'poisonous_potato', 'pufferfish'].includes(f.item.name))
    .sort((a, b) => b.food.foodPoints - a.food.foodPoints);
  if (!foods.length) return 'Kein Essen im Inventar.';
  if (bot.food >= 20) return 'Bin satt.';
  await bot.equip(foods[0].item, 'hand');
  await bot.consume();
  return `${foods[0].item.name} gegessen. Hunger jetzt ${bot.food}/20.`;
}

function summarizeRecipe(mcData, recipe) {
  const counts = new Map();
  const add = (id, n) => {
    if (id == null || id < 0) return;
    const name = mcData.items[id]?.name || `id${id}`;
    counts.set(name, (counts.get(name) || 0) + n);
  };
  if (recipe.delta) {
    for (const d of recipe.delta) if (d.count < 0) add(d.id, -d.count);
  }
  return [...counts.entries()].map(([n, c]) => `${c}x ${n}`).join(', ') || 'unbekannt';
}
