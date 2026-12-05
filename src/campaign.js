// Etappenplan zum Durchspielen: von Holz bis zum Enderdrachen.
// Meilensteine werden aus dem Spielzustand erkannt und dauerhaft gespeichert.
// Hinweise gelten für Java Edition ab 1.18 (neue Höhen, Deepslate).

const has = (bot, pred, min = 1) =>
  bot.inventory.items().filter((i) => pred(i.name)).reduce((s, i) => s + i.count, 0) >= min;
const hasItem = (bot, name, min = 1) => has(bot, (n) => n === name, min);
// alle Slots inkl. angezogener Rüstung und Zweithand
const anyEquipped = (bot, pred) => (bot.inventory.slots ?? bot.inventory.items()).some((i) => i && pred(i.name));
const dimension = (bot) => String(bot.game?.dimension || '').replace('minecraft:', '');

export const MILESTONES = [
  {
    id: 'wood',
    title: 'Holz sammeln',
    check: (b) => has(b, (n) => n.endsWith('_log') || n.endsWith('_planks'), 4),
    hint: 'Bäume fällen (collect_block "log", 6–8 Stämme). Zu Brettern verarbeiten.',
  },
  {
    id: 'crafting_table',
    title: 'Werkbank',
    check: (b, mcData) => hasItem(b, 'crafting_table') || !!b.findBlock({ matching: mcData.blocksByName.crafting_table.id, maxDistance: 16 }),
    hint: '4 Bretter -> crafting_table, neben dir platzieren. Position mit remember merken.',
  },
  {
    id: 'wooden_pickaxe',
    title: 'Holzspitzhacke',
    check: (b) => anyEquipped(b, (n) => /_pickaxe$/.test(n)),
    hint: 'sticks craften, dann wooden_pickaxe an der Werkbank.',
  },
  {
    id: 'stone_pickaxe',
    title: 'Steinwerkzeug',
    check: (b) => anyEquipped(b, (n) => /^(stone|iron|diamond|netherite)_pickaxe$/.test(n)),
    hint: 'Stein abbauen (gibt cobblestone), stone_pickaxe + stone_sword craften. Gleich 8 cobblestone extra für einen Ofen.',
  },
  {
    id: 'furnace',
    title: 'Ofen und Kohle',
    check: (b, mcData) =>
      (hasItem(b, 'furnace') || !!b.findBlock({ matching: mcData.blocksByName.furnace.id, maxDistance: 16 })) &&
      has(b, (n) => n === 'coal' || n === 'charcoal', 1),
    hint: '8 cobblestone -> furnace. Kohle (coal_ore) liegt oft an Hängen. Notfalls Holzkohle: smelt oak_log mit planks.',
  },
  {
    id: 'iron',
    title: 'Eisen',
    check: (b) => has(b, (n) => n === 'iron_ingot', 3) || anyEquipped(b, (n) => /^iron_/.test(n)),
    hint: 'iron_ore auf Y 0–60 in Höhlen. Mit Steinspitzhacke abbauen -> raw_iron, im Ofen schmelzen (smelt). Mind. 10 Eisen sammeln.',
  },
  {
    id: 'iron_gear',
    title: 'Eisenausrüstung',
    check: (b) => anyEquipped(b, (n) => /^(iron|diamond|netherite)_pickaxe$/.test(n)) && anyEquipped(b, (n) => /^(iron|diamond)_(chestplate|sword)$/.test(n)),
    hint: 'iron_pickaxe (3 Eisen), iron_sword (2), dann Rüstung: chestplate (8) ist am wertvollsten. Rüstung mit equip anziehen. Schild (shield) aus 1 Eisen + 6 Brettern.',
  },
  {
    id: 'bucket',
    title: 'Wassereimer',
    check: (b) => has(b, (n) => n === 'water_bucket' || n === 'bucket'),
    hint: '3 Eisen -> bucket. An Wasser mit bot.activateItem() füllen (Blick auf Wasserblock). Wasser löscht Lava und macht aus Lavaquellen Obsidian.',
  },
  {
    id: 'diamond',
    title: 'Diamanten',
    check: (b) => has(b, (n) => n === 'diamond' || /^diamond_/.test(n)),
    hint: 'Am häufigsten auf Y -58 bis -54. Treppe nach unten graben (nie senkrecht unter dir!), dann Gänge im Abstand von 3 Blöcken. Eisenspitzhacke nötig. Vorsicht Lava: Wassereimer griffbereit.',
  },
  {
    id: 'diamond_pickaxe',
    title: 'Diamantspitzhacke',
    check: (b) => anyEquipped(b, (n) => /^(diamond|netherite)_pickaxe$/.test(n)),
    hint: '3 diamond + 2 stick an der Werkbank.',
  },
  {
    id: 'obsidian',
    title: 'Obsidian (10)',
    check: (b) => hasItem(b, 'obsidian', 10) || dimension(b) !== 'overworld',
    hint: 'Mit Diamantspitzhacke abbauen. Obsidian entsteht, wo Wasser auf stehende Lava (Quelle) trifft. Auch flint_and_steel bauen (Eisen + flint aus gravel).',
  },
  {
    id: 'nether',
    title: 'Nether betreten',
    check: (b) => dimension(b) === 'the_nether',
    hint: 'Portalrahmen 4 breit x 5 hoch aus Obsidian (Ecken optional, also 10 Blöcke), innen mit flint_and_steel anzünden. Portal-Koordinaten mit remember merken!',
  },
  {
    id: 'blaze_rods',
    title: 'Lohenruten (7)',
    check: (b) => hasItem(b, 'blaze_rod', 7) || has(b, (n) => n === 'blaze_powder', 14) || has(b, (n) => n === 'ender_eye', 12),
    hint: 'Netherfestung suchen (dunkle nether_bricks). Lohen (blaze) am Spawner bekämpfen, Schwert + Rüstung, Essen dabei. Feuerresistenz hilft, ist aber optional.',
  },
  {
    id: 'ender_pearls',
    title: 'Enderperlen (12)',
    check: (b) => hasItem(b, 'ender_pearl', 12) || hasItem(b, 'ender_eye', 12),
    hint: 'Endermen nachts in der Oberwelt oder im Warped Forest jagen (nicht ansehen, bevor du bereit bist). Alternative: mit Gold bei Piglins tauschen.',
  },
  {
    id: 'eyes',
    title: 'Enderaugen (12)',
    check: (b) => hasItem(b, 'ender_eye', 12) || dimension(b) === 'the_end',
    hint: 'blaze_rod -> blaze_powder, dann blaze_powder + ender_pearl -> ender_eye.',
  },
  {
    id: 'stronghold',
    title: 'Festung finden',
    check: (b, mcData) => dimension(b) === 'the_end' || !!b.findBlock({ matching: mcData.blocksByName.end_portal_frame.id, maxDistance: 24 }),
    hint: 'Enderauge werfen (bot.activateItem mit ender_eye in der Hand), Flugrichtung beobachten (Entity eye_of_ender), Richtung folgen, wiederholen. Wo es nach unten fällt: graben. Koordinaten merken.',
  },
  {
    id: 'the_end',
    title: 'Das End betreten',
    check: (b) => dimension(b) === 'the_end',
    hint: 'Fehlende Enderaugen in die end_portal_frame-Blöcke setzen (activateBlock mit ender_eye in der Hand), dann ins Portal springen. Vorher: volle Rüstung, Bogen + Pfeile, Blöcke zum Bauen, viel Essen, Betten optional.',
  },
  {
    id: 'dragon',
    title: 'Enderdrache besiegt',
    check: () => false, // wird über das entityDead-Event gesetzt
    hint: 'Zuerst die End-Kristalle auf den Obsidiansäulen zerstören (Pfeile oder hochbauen). Danach den Drachen schlagen, wenn er auf dem Brunnen in der Mitte landet. Nicht ins Leere fallen!',
  },
];

export class Campaign {
  constructor(stateStore, { target = 'diamond_pickaxe' } = {}) {
    this.state = stateStore;
    const idx = MILESTONES.findIndex((m) => m.id === target);
    this.targetIndex = idx === -1 ? MILESTONES.findIndex((m) => m.id === 'diamond_pickaxe') : idx;
    this.target = MILESTONES[this.targetIndex].id;
  }

  achieved(id) {
    return !!this.state.data.milestones[id];
  }

  mark(id) {
    if (this.achieved(id)) return false;
    this.state.data.milestones[id] = new Date().toISOString();
    // Spätere Etappe erreicht -> frühere gelten als erledigt
    const i = MILESTONES.findIndex((m) => m.id === id);
    for (const m of MILESTONES.slice(0, i)) this.state.data.milestones[m.id] ??= this.state.data.milestones[id];
    this.state.save();
    return true;
  }

  // Prüft den Spielzustand, liefert neu erreichte Meilensteine
  check(bot, mcData) {
    const fresh = [];
    for (const m of MILESTONES) {
      if (this.achieved(m.id)) continue;
      try {
        if (m.check(bot, mcData) && this.mark(m.id)) fresh.push(m);
      } catch {
        /* Prüfung kann vor dem Laden der Welt fehlschlagen */
      }
    }
    return fresh;
  }

  current() {
    return MILESTONES.slice(0, this.targetIndex + 1).find((m) => !this.achieved(m.id)) ?? null;
  }

  done() {
    return this.achieved(this.target);
  }

  summary() {
    const cur = this.current();
    return {
      target: this.target,
      current: cur?.id ?? null,
      milestones: MILESTONES.slice(0, this.targetIndex + 1).map((m) => ({
        id: m.id,
        title: m.title,
        achieved: this.state.data.milestones[m.id] ?? null,
      })),
      deaths: this.state.data.deaths.length,
    };
  }

  taskFor() {
    const cur = this.current();
    if (!cur) return null;
    const idx = MILESTONES.indexOf(cur);
    const next = MILESTONES.slice(idx + 1, this.targetIndex + 1).slice(0, 2).map((m) => m.title);
    const lastDeath = this.state.data.deaths.at(-1);
    const recentDeath =
      lastDeath && Date.now() - Date.parse(lastDeath.time) < 10 * 60_000
        ? `\nACHTUNG: Du bist vor kurzem gestorben (${lastDeath.reason || 'unbekannt'}) bei ${lastDeath.position} in ${lastDeath.dimension}. ` +
          'Deine Items liegen dort ca. 5 Minuten. Lohnt es sich, sie zu holen? Vermeide die Todesursache.'
        : '';
    return [
      `KAMPAGNE: Spiele Minecraft durch. Endziel: "${MILESTONES[this.targetIndex].title}".`,
      `Aktuelle Etappe (${idx + 1}/${this.targetIndex + 1}): ${cur.title}.`,
      `Strategie-Hinweis: ${cur.hint}`,
      next.length ? `Danach kommen: ${next.join(', ')}. Sammle gern schon passende Ressourcen mit.` : '',
      'Arbeite in kleinen Teilschritten. Rufe done auf, wenn die Etappe erreicht ist oder du nach mehreren Versuchen nicht weiterkommst (dann mit Begründung, was fehlt).',
      recentDeath,
    ]
      .filter(Boolean)
      .join('\n');
  }
}
