// Übersetzt den Spielzustand in kompakten Text für das LLM.

const HOSTILE = new Set([
  'zombie', 'husk', 'drowned', 'skeleton', 'stray', 'creeper', 'spider', 'cave_spider', 'enderman', 'witch',
  'slime', 'phantom', 'pillager', 'vindicator', 'blaze', 'ghast', 'magma_cube', 'wither_skeleton', 'piglin_brute',
  'hoglin', 'zoglin', 'silverfish', 'endermite', 'guardian', 'shulker', 'ender_dragon', 'warden', 'breeze', 'bogged',
]);

// Blöcke, deren Lage für den Fortschritt wichtig ist (nächste Position wird gemeldet)
const NOTABLE = [
  'coal_ore', 'deepslate_coal_ore', 'iron_ore', 'deepslate_iron_ore', 'copper_ore', 'gold_ore', 'deepslate_gold_ore',
  'redstone_ore', 'deepslate_redstone_ore', 'lapis_ore', 'deepslate_lapis_ore', 'diamond_ore', 'deepslate_diamond_ore',
  'emerald_ore', 'nether_gold_ore', 'nether_quartz_ore', 'ancient_debris',
  'lava', 'water', 'obsidian', 'gravel', 'sand',
  'crafting_table', 'furnace', 'chest', 'barrel', 'spawner', 'bed', 'white_bed', 'red_bed',
  'nether_portal', 'nether_bricks', 'end_portal_frame', 'end_portal', 'bedrock',
];

const fmt = (v) => `${Math.floor(v.x)}, ${Math.floor(v.y)}, ${Math.floor(v.z)}`;

export function observe(bot, { blockRadius = 16, notableRadius = 32, entityRadius = 24 } = {}) {
  const pos = bot.entity.position;
  const dim = String(bot.game?.dimension || 'overworld').replace('minecraft:', '');

  const inventory =
    bot.inventory
      .items()
      .map((i) => `${i.name} x${i.count}`)
      .join(', ') || 'leer';

  const armorSlots = [5, 6, 7, 8].map((s) => bot.inventory.slots?.[s]?.name).filter(Boolean);
  const offhand = bot.inventory.slots?.[45]?.name;

  const entities = Object.values(bot.entities)
    .filter((e) => e !== bot.entity && e.position && e.position.distanceTo(pos) <= entityRadius)
    .sort((a, b) => a.position.distanceTo(pos) - b.position.distanceTo(pos));
  const hostiles = entities.filter((e) => HOSTILE.has(e.name));
  const others = entities.filter((e) => !HOSTILE.has(e.name)).slice(0, 10);
  const ent = (e) => `${e.username || e.name || 'unbekannt'} ${e.position.distanceTo(pos).toFixed(1)}m @ ${fmt(e.position)}`;

  const timeOfDay = bot.time?.timeOfDay ?? 0;
  const isDay = timeOfDay < 13000 || timeOfDay > 23000;
  const below = bot.blockAt(pos.offset(0, -1, 0));
  const biome = below?.biome?.name ?? 'unbekannt';

  const lines = [
    `Dimension: ${dim} | Position: ${fmt(pos)} | Biom: ${biome} | ${dim === 'overworld' ? (isDay ? 'Tag' : 'Nacht') : ''} (time ${timeOfDay})`,
    `Gesundheit: ${Math.round(bot.health)}/20 | Hunger: ${Math.round(bot.food)}/20 | Sauerstoff: ${bot.oxygenLevel ?? 20}/20`,
    `In der Hand: ${bot.heldItem?.name ?? 'nichts'} | Zweithand: ${offhand ?? 'nichts'} | Rüstung: ${armorSlots.join(', ') || 'keine'}`,
    `Inventar: ${inventory}`,
    `Feinde in ${entityRadius}m: ${hostiles.length ? hostiles.slice(0, 8).map(ent).join('; ') : 'keine'}`,
    `Andere Entities: ${others.length ? others.map(ent).join('; ') : 'keine'}`,
    `Wichtige Blöcke in ${notableRadius}m (nächster Fund): ${notableBlocks(bot, notableRadius) || 'keine'}`,
    `Blöcke in ${blockRadius}m (häufigste): ${nearbyBlockSummary(bot, blockRadius) || 'keine Info'}`,
  ];
  return lines.join('\n');
}

const BORING = new Set(['air', 'cave_air', 'void_air']);

function nearbyBlockSummary(bot, radius) {
  const positions = bot.findBlocks({
    matching: (b) => b && !BORING.has(b.name),
    maxDistance: radius,
    count: 3000,
  });
  const counts = new Map();
  for (const p of positions) {
    const b = bot.blockAt(p);
    if (!b) continue;
    counts.set(b.name, (counts.get(b.name) || 0) + 1);
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 15)
    .map(([n, c]) => `${n}(${c})`)
    .join(', ');
}

function notableBlocks(bot, radius) {
  const reg = bot.registry?.blocksByName;
  if (!reg) return '';
  const me = bot.entity.position;
  const found = [];
  // Je Typ eine eigene Suche: sonst verdrängen häufige Blöcke (Wasser, Lava) die seltenen.
  // findBlocks überspringt Chunk-Sektionen ohne den Block -> schnell genug.
  for (const name of NOTABLE) {
    const id = reg[name]?.id;
    if (id === undefined) continue;
    const p = bot.findBlocks({ matching: id, maxDistance: radius, count: 1 })[0];
    if (p) found.push({ name, pos: p, d: p.distanceTo(me) });
  }
  return found
    .sort((a, b) => a.d - b.d)
    .map((f) => `${f.name} @ ${fmt(f.pos)} [${f.d.toFixed(0)}m]`)
    .join('; ');
}
