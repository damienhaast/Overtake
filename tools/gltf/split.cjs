// Zet .glb-modellen om naar .gltf + .bin, met alle texturen in één gedeelde map (dubbele texturen
// één keer). Zo blijft elk bestand onder de 25 MB van Cloudflare Pages.
//
// Gebruik (vanuit de projectmap):
//   node tools/gltf/split.cjs <texturenmap> <model.glb> [<model.glb> ...]
//   bv. node tools/gltf/split.cjs public/models/textures public/models/Body.glb public/models/circuits/yas-marina.glb
// Het .gltf-bestand komt naast het .glb-bestand; het .glb-bestand blijft staan (zelf weggooien).
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { readGltf, viewBytes, writeGltf } = require('./io.cjs');

const [texDir, ...files] = process.argv.slice(2);
if (!texDir || !files.length) { console.error('gebruik: node tools/gltf/split.cjs <texturenmap> <model.glb> ...'); process.exit(1); }
fs.mkdirSync(texDir, { recursive: true });

// bestaande texturen in de map: hash -> naam (zodat een tweede run ze hergebruikt)
const byHash = new Map(), used = new Set();
const hash = b => crypto.createHash('sha1').update(b).digest('hex');
for (const f of fs.readdirSync(texDir)) { used.add(f.toLowerCase()); byHash.set(hash(fs.readFileSync(path.join(texDir, f))), f); }
const EXT = { 'image/png': '.png', 'image/jpeg': '.jpg', 'image/webp': '.webp', 'image/ktx2': '.ktx2' };
const clean = s => (s || 'texture').normalize('NFKD').replace(/[^\w.-]+/g, '_').replace(/^_+|_+$/g, '') || 'texture';

for (const file of files) {
  const { j, BIN } = readGltf(file);
  const out = file.replace(/\.glb$/i, '.gltf');
  const rel = path.relative(path.dirname(out), texDir).split(path.sep).join('/');
  const imageViews = new Set();
  for (const im of j.images || []) {
    if (im.bufferView === undefined) continue;
    const data = viewBytes(j, BIN, im.bufferView);
    const h = hash(data);
    let name = byHash.get(h);
    if (!name) {
      const ext = EXT[im.mimeType] || path.extname(im.name || '') || '.bin';
      const base = clean((im.name || 'texture').replace(/\.(png|jpe?g|webp|ktx2)$/i, ''));
      name = base + ext;
      for (let n = 2; used.has(name.toLowerCase()); n++) name = `${base}_${n}${ext}`;
      fs.writeFileSync(path.join(texDir, name), data);
      used.add(name.toLowerCase()); byHash.set(h, name);
    }
    imageViews.add(im.bufferView);
    delete im.bufferView;
    im.uri = encodeURI(`${rel}/${name}`);
  }
  // buffer views zonder de texturen; verwijzingen hernummeren
  const remap = new Map(), views = [];
  j.bufferViews.forEach((bv, i) => {
    if (imageViews.has(i)) return;
    remap.set(i, views.length); views.push({ bv, data: viewBytes(j, BIN, i) });
  });
  for (const a of j.accessors || []) {
    if (a.bufferView !== undefined) a.bufferView = remap.get(a.bufferView);
    if (a.sparse) { a.sparse.indices.bufferView = remap.get(a.sparse.indices.bufferView); a.sparse.values.bufferView = remap.get(a.sparse.values.bufferView); }
  }
  writeGltf(out, j, views);
  const binSize = fs.statSync(out.replace(/\.gltf$/i, '.bin')).size;
  console.log(`${path.basename(file)} -> ${path.basename(out)} (+ .bin ${(binSize / 1e6).toFixed(1)} MB), ${imageViews.size} texturen`);
}
