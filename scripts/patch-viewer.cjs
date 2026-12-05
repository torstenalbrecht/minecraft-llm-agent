// Patcht die 3D-Ansicht (prismarine-viewer), damit die Kamera dem Bot ständig folgt.
//
// Original: Die Kamera wird nur beim ersten Positions-Update auf den Bot gesetzt,
// und das nur, wenn der Bot über Y 0 steht. Danach läuft er aus dem Bild.
// Neu: Ziel und Kamera werden bei jeder Bewegung um denselben Versatz verschoben.
// Drehen und Zoomen mit der Maus bleiben erhalten, der Bot bleibt in der Mitte.
//
// Läuft automatisch nach npm install/ci (postinstall). Idempotent.

const fs = require('node:fs');
const path = require('node:path');

const MARKER = '/*llm-agent-follow*/';
const OFFSET_Y = 10; // Kamera-Abstand beim ersten Bild
const OFFSET_Z = 12;

function patchSource(src) {
  if (src.includes(MARKER)) return { src, status: 'bereits gepatcht' };

  // Minifizierter Ausschnitt aus lib/index.js, Variablennamen werden aufgefangen:
  // if(t.y>0&&s&&(h.target.set(t.x,t.y,t.z),u.camera.position.set(t.x,t.y+20,t.z+20),h.update(),s=!1),i){
  const re =
    /if\((\w+)\.y>0&&(\w+)&&\((\w+)\.target\.set\(\1\.x,\1\.y,\1\.z\),(\w+)\.camera\.position\.set\(\1\.x,\1\.y\+20,\1\.z\+20\),\3\.update\(\),\2=!1\),(\w+)\)/;
  const m = src.match(re);
  if (!m) return { src, status: 'Muster nicht gefunden' };
  const [whole, pos, first, controls, viewer, addMesh] = m;

  const follow =
    `${MARKER}${controls}&&((${first}?(${controls}.target.set(${pos}.x,${pos}.y,${pos}.z),` +
    `${viewer}.camera.position.set(${pos}.x,${pos}.y+${OFFSET_Y},${pos}.z+${OFFSET_Z}),${first}=!1):` +
    `(${viewer}.camera.position.x+=${pos}.x-${controls}.target.x,` +
    `${viewer}.camera.position.y+=${pos}.y-${controls}.target.y,` +
    `${viewer}.camera.position.z+=${pos}.z-${controls}.target.z,` +
    `${controls}.target.set(${pos}.x,${pos}.y,${pos}.z))),${controls}.update())`;

  return { src: src.replace(whole, `if((${follow}),${addMesh})`), status: 'gepatcht' };
}

function main() {
  let file;
  try {
    file = path.join(path.dirname(require.resolve('prismarine-viewer/package.json')), 'public', 'index.js');
  } catch {
    console.log('[patch-viewer] prismarine-viewer nicht installiert – übersprungen');
    return;
  }
  const { src, status } = patchSource(fs.readFileSync(file, 'utf8'));
  if (status === 'gepatcht') fs.writeFileSync(file, src);
  const warn = status === 'Muster nicht gefunden';
  console[warn ? 'warn' : 'log'](
    `[patch-viewer] ${status}${warn ? ' – andere prismarine-viewer-Version? Kamera folgt dem Bot dann nicht.' : ''}`,
  );
}

module.exports = { patchSource, MARKER };
if (require.main === module) main();
