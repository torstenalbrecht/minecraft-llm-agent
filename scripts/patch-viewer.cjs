// Patches the 3D view (prismarine-viewer) so that the camera follows the bot all the time.
//
// Original: the camera is only set to the bot at the first position update,
// and only if the bot is above Y 0. After that it walks out of the picture.
// New: with every movement the target and the camera are shifted by the same offset.
// Rotating and zooming with the mouse keep working, the bot stays in the centre.
//
// Runs automatically after npm install/ci (postinstall). Idempotent.

const fs = require('node:fs');
const path = require('node:path');

const MARKER = '/*llm-agent-follow*/';
const OFFSET_Y = 10; // camera distance for the first image
const OFFSET_Z = 12;

function patchSource(src) {
  if (src.includes(MARKER)) return { src, status: 'already patched' };

  // Minified section of lib/index.js, variable names are captured:
  // if(t.y>0&&s&&(h.target.set(t.x,t.y,t.z),u.camera.position.set(t.x,t.y+20,t.z+20),h.update(),s=!1),i){
  const re =
    /if\((\w+)\.y>0&&(\w+)&&\((\w+)\.target\.set\(\1\.x,\1\.y,\1\.z\),(\w+)\.camera\.position\.set\(\1\.x,\1\.y\+20,\1\.z\+20\),\3\.update\(\),\2=!1\),(\w+)\)/;
  const m = src.match(re);
  if (!m) return { src, status: 'pattern not found' };
  const [whole, pos, first, controls, viewer, addMesh] = m;

  const follow =
    `${MARKER}${controls}&&((${first}?(${controls}.target.set(${pos}.x,${pos}.y,${pos}.z),` +
    `${viewer}.camera.position.set(${pos}.x,${pos}.y+${OFFSET_Y},${pos}.z+${OFFSET_Z}),${first}=!1):` +
    `(${viewer}.camera.position.x+=${pos}.x-${controls}.target.x,` +
    `${viewer}.camera.position.y+=${pos}.y-${controls}.target.y,` +
    `${viewer}.camera.position.z+=${pos}.z-${controls}.target.z,` +
    `${controls}.target.set(${pos}.x,${pos}.y,${pos}.z))),${controls}.update())`;

  return { src: src.replace(whole, `if((${follow}),${addMesh})`), status: 'patched' };
}

function main() {
  let file;
  try {
    file = path.join(path.dirname(require.resolve('prismarine-viewer/package.json')), 'public', 'index.js');
  } catch {
    console.log('[patch-viewer] prismarine-viewer not installed – skipped');
    return;
  }
  const { src, status } = patchSource(fs.readFileSync(file, 'utf8'));
  if (status === 'patched') fs.writeFileSync(file, src);
  const warn = status === 'pattern not found';
  console[warn ? 'warn' : 'log'](
    `[patch-viewer] ${status}${warn ? ' – different prismarine-viewer version? The camera will not follow the bot then.' : ''}`,
  );
}

module.exports = { patchSource, MARKER };
if (require.main === module) main();
