// Zet de lichtmasten (LAMPS) en hun lampkoppen (EMISSION) uit Blender in het circuit-model.
// Invoer: een dump uit Blender (lamps_dump.json: per object driehoeken met positie, normaal en UV in
// de lokale coördinaten van het .blend-object = de coördinaten van het circuit-model) en de
// lamptextuur (PNG). Bestaande LAMPS/EMISSION-nodes in het model worden vervangen.
//
// Gebruik (vanuit de projectmap):
//   node tools/lamps/add-lamps.cjs <lamps_dump.json> <lamptextuur.png> public/models/circuits/yas-marina.gltf
const fs = require('fs');
const path = require('path');
const { readGltf, viewBytes, writeGltf } = require('../gltf/io.cjs');

const [DUMP, TEX, FILE] = process.argv.slice(2);
const dump = JSON.parse(fs.readFileSync(DUMP, 'utf8'));
const { j, BIN } = readGltf(FILE);
const TEX_DIR = path.join(path.dirname(FILE), '..', 'textures');
const TEX_NAME = 'lamp_bulbs.png';
fs.copyFileSync(TEX, path.join(TEX_DIR, TEX_NAME));

// ---- oude LAMPS/EMISSION weghalen (nodes, meshes, accessors en views blijven als ongebruikt achter
//      en worden hieronder niet meegekopieerd) ----
const NAMES = ['LAMPS', 'EMISSION'];
const scene = j.scenes[j.scene ?? 0];
const oldNodes = new Set(j.nodes.map((n, i) => (NAMES.includes(n.name) ? i : -1)).filter(i => i >= 0));
scene.nodes = scene.nodes.filter(i => !oldNodes.has(i));
for (const i of oldNodes) { j.nodes[i].mesh = undefined; j.nodes[i].name += '_removed'; }

// ---- buffer views: alles wat nog door accessors gebruikt wordt ----
const usedViews = new Set();
const liveMeshes = new Set(j.nodes.filter(n => n.mesh !== undefined).map(n => n.mesh));
const liveAcc = new Set();
for (const mi of liveMeshes) for (const p of j.meshes[mi].primitives) { for (const a of Object.values(p.attributes)) liveAcc.add(a); if (p.indices !== undefined) liveAcc.add(p.indices); }
for (const a of liveAcc) usedViews.add(j.accessors[a].bufferView);
const views = [], remap = new Map();
j.bufferViews.forEach((bv, i) => { if (!usedViews.has(i)) return; remap.set(i, views.length); views.push({ bv, data: viewBytes(j, BIN, i) }); });
for (const a of j.accessors) a.bufferView = remap.has(a.bufferView) ? remap.get(a.bufferView) : 0; // ongebruikte wijzen nergens heen

function addView(arr, target) {
  views.push({ bv: { target }, data: Buffer.from(arr.buffer, arr.byteOffset, arr.byteLength) });
  return views.length - 1;
}
function addAcc(arr, type, target, minmax) {
  const comps = { VEC3: 3, VEC2: 2, SCALAR: 1 }[type];
  const acc = { bufferView: addView(arr, target), componentType: arr instanceof Uint32Array ? 5125 : 5126, count: arr.length / comps, type };
  if (minmax) {
    acc.min = [Infinity, Infinity, Infinity]; acc.max = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < arr.length; i += 3) for (let c = 0; c < 3; c++) { acc.min[c] = Math.min(acc.min[c], arr[i + c]); acc.max[c] = Math.max(acc.max[c], arr[i + c]); }
  }
  j.accessors.push(acc);
  return j.accessors.length - 1;
}
/** Driehoekensoep -> geïndexeerde mesh (gelijke hoekpunten samengevoegd). */
function indexed({ pos, nrm, uv }) {
  const map = new Map(), P = [], N = [], T = [], I = [];
  for (let k = 0; k < pos.length / 3; k++) {
    const key = `${pos[3 * k]},${pos[3 * k + 1]},${pos[3 * k + 2]},${nrm[3 * k]},${nrm[3 * k + 1]},${nrm[3 * k + 2]},${uv[2 * k] ?? 0},${uv[2 * k + 1] ?? 0}`;
    let v = map.get(key);
    if (v === undefined) {
      v = P.length / 3; map.set(key, v);
      P.push(pos[3 * k], pos[3 * k + 1], pos[3 * k + 2]); N.push(nrm[3 * k], nrm[3 * k + 1], nrm[3 * k + 2]); T.push(uv[2 * k] ?? 0, uv[2 * k + 1] ?? 0);
    }
    I.push(v);
  }
  return { P: new Float32Array(P), N: new Float32Array(N), T: new Float32Array(T), I: new Uint32Array(I) };
}

// ---- materialen ----
j.images = j.images || []; j.textures = j.textures || []; j.samplers = j.samplers || [];
let img = j.images.findIndex(im => im.uri && im.uri.endsWith('/' + TEX_NAME));
if (img < 0) { j.images.push({ name: 'lamp_bulbs', uri: `../textures/${TEX_NAME}`, mimeType: 'image/png' }); img = j.images.length - 1; }
let tex = j.textures.findIndex(t => t.source === img);
if (tex < 0) { j.samplers.push({ magFilter: 9729, minFilter: 9987 }); j.textures.push({ sampler: j.samplers.length - 1, source: img }); tex = j.textures.length - 1; }
function material(name, def) {
  let i = j.materials.findIndex(m => m.name === name);
  if (i < 0) { j.materials.push({}); i = j.materials.length - 1; }
  j.materials[i] = { name, ...def };
  return i;
}
// LAMPS: materiaal tentrail_57 uit Blender (wit metaal, ruwheid 0,1)
const matMast = material('Lampmast', { pbrMetallicRoughness: { baseColorFactor: [1, 1, 1, 1], metallicFactor: 1, roughnessFactor: 0.1 } });
// EMISSION: lampkoppen (textuur Image_62 uit tentrail_89). Emissie staat hier aan (wit, met dezelfde textuur);
// de game zet de sterkte: 's nachts fel, overdag uit.
const matBulb = material('Lampkop', {
  pbrMetallicRoughness: { baseColorTexture: { index: tex }, metallicFactor: 0, roughnessFactor: 0.5 },
  emissiveTexture: { index: tex }, emissiveFactor: [1, 1, 1],
});

for (const [name, data, mat] of [['LAMPS', dump.lamps, matMast], ['EMISSION', dump.bulbs, matBulb]]) {
  const m = indexed(data);
  j.meshes.push({ name, primitives: [{ attributes: { POSITION: addAcc(m.P, 'VEC3', 34962, true), NORMAL: addAcc(m.N, 'VEC3', 34962), TEXCOORD_0: addAcc(m.T, 'VEC2', 34962) }, indices: addAcc(m.I, 'SCALAR', 34963), material: mat }] });
  j.nodes.push({ name, mesh: j.meshes.length - 1 });
  scene.nodes.push(j.nodes.length - 1);
  console.log(`${name}: ${m.P.length / 3} vertices, ${m.I.length / 3} driehoeken`);
}
writeGltf(FILE, j, views);
console.log('geschreven:', FILE);
