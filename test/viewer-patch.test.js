import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { patchSource, MARKER } = require('../scripts/patch-viewer.cjs');

// Section in the form in which it appears in the minified bundle
const original =
  'o.on("position",(({pos:t,addMesh:i,yaw:r,pitch:o})=>{if(t.y>0&&s&&(h.target.set(t.x,t.y,t.z),' +
  'u.camera.position.set(t.x,t.y+20,t.z+20),h.update(),s=!1),i){draw()}}))';
const { src, status } = patchSource(original);
assert.equal(status, 'patched');
assert.ok(src.includes(MARKER));
assert.ok(!src.includes('t.y>0&&s'), 'Y>0-Bedingung entfernt');
assert.equal(patchSource(src).status, 'already patched', 'idempotent');
assert.equal(patchSource('other code').status, 'pattern not found');

// Recreate the behaviour: the camera follows, the distance stays
let draws = 0;
const draw = () => draws++;
const vec = () => ({ x: 0, y: 0, z: 0, set(x, y, z) { Object.assign(this, { x, y, z }); } });
const h = { target: vec(), update() {} };
const u = { camera: { position: vec() } };
let s = true;
let handler;
const o = { on: (_n, fn) => { handler = fn; } };
new Function('o', 'h', 'u', 'draw', 'sRef', `let s = sRef.s; ${src.replace('s=!1', 'sRef.s=s=!1')}`)(o, h, u, draw, { s });
handler({ pos: { x: 0, y: -50, z: 0 }, addMesh: true });          // below Y 0 -> align anyway
assert.deepEqual([h.target.y, u.camera.position.y], [-50, -40]);
handler({ pos: { x: 30, y: -55, z: 7 }, addMesh: true });         // the bot walks on
assert.deepEqual([h.target.x, h.target.y, h.target.z], [30, -55, 7]);
assert.deepEqual([u.camera.position.x, u.camera.position.y, u.camera.position.z], [30, -45, 19], 'Abstand bleibt gleich');
assert.equal(draws, 2, 'Bot-Modell wird weiter gezeichnet');

// The installed version is patched
const installed = fs.readFileSync(require.resolve('prismarine-viewer/public/index.js'), 'utf8');
assert.ok(installed.includes(MARKER), 'npm postinstall has patched the viewer');

console.log('✔ Viewer patch tests passed');
