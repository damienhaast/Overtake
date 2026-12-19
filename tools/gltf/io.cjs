// Lezen en schrijven van glTF: .glb (één bestand) of .gltf + .bin met losse texturen.
const fs = require('fs');
const path = require('path');

/** Leest een .glb of .gltf. Geeft { j (JSON), BIN (Buffer van buffer 0), dir }. */
function readGltf(file) {
  const dir = path.dirname(file);
  if (file.toLowerCase().endsWith('.glb')) {
    const b = fs.readFileSync(file);
    const jlen = b.readUInt32LE(12);
    const j = JSON.parse(b.slice(20, 20 + jlen));
    const binLen = b.readUInt32LE(20 + jlen);
    const BIN = b.slice(20 + jlen + 8, 20 + jlen + 8 + binLen);
    return { j, BIN, dir };
  }
  const j = JSON.parse(fs.readFileSync(file, 'utf8'));
  const BIN = j.buffers?.[0]?.uri ? fs.readFileSync(path.join(dir, decodeURIComponent(j.buffers[0].uri))) : Buffer.alloc(0);
  return { j, BIN, dir };
}

/** Bytes van een buffer view. */
function viewBytes(j, BIN, i) {
  const bv = j.bufferViews[i];
  return BIN.slice(bv.byteOffset || 0, (bv.byteOffset || 0) + bv.byteLength);
}

/**
 * Bouwt een nieuwe buffer uit `views` (lijst van { bv, data }) en schrijft het bestand:
 * .glb = alles in één bestand, .gltf = JSON + <naam>.bin ernaast (images met uri blijven los).
 */
function writeGltf(file, j, views) {
  const chunks = []; let off = 0;
  j.bufferViews = views.map(({ bv, data }) => {
    const pad = (4 - (off % 4)) % 4; if (pad) { chunks.push(Buffer.alloc(pad)); off += pad; }
    const out = { ...bv, buffer: 0, byteOffset: off, byteLength: data.length };
    chunks.push(data); off += data.length;
    return out;
  });
  let bin = Buffer.concat(chunks);
  const bpad = (4 - (bin.length % 4)) % 4; if (bpad) bin = Buffer.concat([bin, Buffer.alloc(bpad)]);
  if (file.toLowerCase().endsWith('.glb')) {
    j.buffers = [{ byteLength: bin.length }];
    let js = Buffer.from(JSON.stringify(j));
    const jpad = (4 - (js.length % 4)) % 4; if (jpad) js = Buffer.concat([js, Buffer.alloc(jpad, 0x20)]);
    const head = Buffer.alloc(12); head.writeUInt32LE(0x46546c67, 0); head.writeUInt32LE(2, 4); head.writeUInt32LE(12 + 8 + js.length + 8 + bin.length, 8);
    const jh = Buffer.alloc(8); jh.writeUInt32LE(js.length, 0); jh.writeUInt32LE(0x4e4f534a, 4);
    const bh = Buffer.alloc(8); bh.writeUInt32LE(bin.length, 0); bh.writeUInt32LE(0x004e4942, 4);
    fs.writeFileSync(file, Buffer.concat([head, jh, js, bh, bin]));
  } else {
    const binName = path.basename(file).replace(/\.gltf$/i, '.bin');
    j.buffers = [{ byteLength: bin.length, uri: encodeURI(binName) }];
    fs.writeFileSync(path.join(path.dirname(file), binName), bin);
    fs.writeFileSync(file, JSON.stringify(j));
  }
}

module.exports = { readGltf, viewBytes, writeGltf };
