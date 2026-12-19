// Curb-generator voor het circuit (.gltf of .glb). Gebruik (vanuit de projectmap):
//   node tools/curbs/curbs.cjs public/models/circuits/yas-marina.gltf public/models/circuits/yas-marina.gltf
// Vervangt alleen de mesh 'Curbs' (de texturen blijven in public/models/textures). Pas special.json aan
// voor extra/bredere curbs per bocht (s = meters vanaf start/finish, side L/R in rijrichting, w = breedte
// in m; w > 1 = extra breed met eigen witte lijn); block.json haalt curbs weg.
// Schrijft ook curbs_mesh.json in de temp-map (om de mesh in Blender te zetten).
const fs = require('fs');
const { readGltf, writeGltf } = require('../gltf/io.cjs');
const [IN, OUT] = process.argv.slice(2);
const { j, BIN } = readGltf(IN);

function readAcc(i) {
  const a = j.accessors[i], bv = j.bufferViews[a.bufferView];
  const n = { VEC3: 3, VEC2: 2, SCALAR: 1 }[a.type];
  const T = a.componentType === 5126 ? Float32Array : a.componentType === 5125 ? Uint32Array : Uint16Array;
  const start = (bv.byteOffset || 0) + (a.byteOffset || 0);
  const stride = bv.byteStride || n * T.BYTES_PER_ELEMENT;
  const out = new T(a.count * n);
  for (let k = 0; k < a.count; k++) for (let c = 0; c < n; c++)
    out[k * n + c] = new T(BIN.buffer.slice(BIN.byteOffset + start + k * stride + c * T.BYTES_PER_ELEMENT, BIN.byteOffset + start + k * stride + (c + 1) * T.BYTES_PER_ELEMENT))[0];
  return out;
}

// ---------- centre line ----------
const road = j.nodes.find(n => n.name === 'Wegdek');
const ex = road.extras;
const P = ex.overtake_path, W = ex.overtake_width;
const N = P.length / 3;
const S = [0];
for (let i = 1; i < N; i++) S.push(S[i - 1] + Math.hypot(P[3 * i] - P[3 * i - 3], P[3 * i + 2] - P[3 * i - 1]));
const LEN = S[N - 1];
const TX = [], TZ = [];
for (let i = 0; i < N; i++) {
  const a = Math.max(0, i - 3), c = Math.min(N - 1, i + 3);
  const dx = P[3 * c] - P[3 * a], dz = P[3 * c + 2] - P[3 * a + 2], l = Math.hypot(dx, dz);
  TX.push(dx / l); TZ.push(dz / l);
}
function idx(s) { let lo = 0, hi = N - 1; while (hi - lo > 1) { const m = (lo + hi) >> 1; if (S[m] <= s) lo = m; else hi = m; } return lo; }
function frame(s) {
  s = Math.max(0, Math.min(LEN - 1e-6, s));
  const i = idx(s), t = (s - S[i]) / (S[i + 1] - S[i] || 1);
  const L = (a, c) => a + (c - a) * t;
  let tx = L(TX[i], TX[i + 1]), tz = L(TZ[i], TZ[i + 1]); const tl = Math.hypot(tx, tz); tx /= tl; tz /= tl;
  return { x: L(P[3 * i], P[3 * i + 3]), y: L(P[3 * i + 1], P[3 * i + 4]), z: L(P[3 * i + 2], P[3 * i + 5]), tx, tz, half: L(W[i], W[i + 1]) / 2 };
}
// right-hand normal (lat > 0 = right side, see analyse.js): (-tz, tx)
const pt = (f, lat) => [f.x - f.tz * lat, f.z + f.tx * lat];

// ---------- curvature (+ = left turn) ----------
const DS = 0.5, NS = Math.floor(LEN / DS);
const heading = [];
for (let k = 0; k <= NS; k++) { const f = frame(k * DS); heading.push(Math.atan2(f.tx, f.tz)); }
const kappa = [];
const HW = 16; // ±8 m
for (let k = 0; k <= NS; k++) {
  const a = Math.max(0, k - HW), c = Math.min(NS, k + HW);
  let d = heading[c] - heading[a]; while (d > Math.PI) d -= 2 * Math.PI; while (d < -Math.PI) d += 2 * Math.PI;
  kappa.push(d / ((c - a) * DS));
}

// ---------- corners ----------
const corners = [];
{
  let k = 0;
  while (k <= NS) {
    if (Math.abs(kappa[k]) < 1 / 220) { k++; continue; }
    const sg = Math.sign(kappa[k]); let e = k;
    while (e <= NS && (Math.sign(kappa[e]) === sg && Math.abs(kappa[e]) >= 1 / 220)) e++;
    let tot = 0, mx = 0, mxk = k;
    for (let q = k; q < e; q++) { tot += kappa[q] * DS; if (Math.abs(kappa[q]) > Math.abs(mx)) { mx = kappa[q]; mxk = q; } }
    if (Math.abs(tot) > 12 * Math.PI / 180) corners.push({ s0: k * DS, s1: e * DS, apex: mxk * DS, R: 1 / Math.abs(mx), turn: tot * 180 / Math.PI, dir: sg > 0 ? 'L' : 'R' });
    k = e;
  }
}

// ---------- width per side over s ----------
// side: 'L' (lat < 0) or 'R' (lat > 0)
const wid = { L: new Float32Array(NS + 1), R: new Float32Array(NS + 1) };
const hgt = { L: new Float32Array(NS + 1), R: new Float32Array(NS + 1) };
function put(side, s0, s1, w, h = 0.03) {
  for (let k = Math.max(0, Math.round(s0 / DS)); k <= Math.min(NS, Math.round(s1 / DS)); k++) {
    if (w > wid[side][k]) wid[side][k] = w;
    if (h > hgt[side][k]) hgt[side][k] = h;
  }
}
const other = d => (d === 'L' ? 'R' : 'L');
/** Marker for a normal curb: exactly the blue strip between the two white lines of the Randlijn. */
const STD = 0.7;

// 1) existing curbs (taken from the satellite earlier): keep them, width 1.0 m
const A = JSON.parse(fs.readFileSync(__dirname + '/basis-curbs.json'));
for (const [s, lat] of A.curb) put(lat > 0 ? 'R' : 'L', s - 0.5, s + 0.5, STD);

// 2) rule-based per corner: apex inside, entry + exit outside, wider in slow corners
for (const c of corners) {
  const inS = c.dir, outS = other(c.dir), len = c.s1 - c.s0;
  const R = c.R;
  const exitLen = R < 25 ? 40 : R < 60 ? 32 : 22;
  // apex: middle of the corner, inside
  put(inS, c.s0 + 0.1 * len - 4, c.s1 - 0.1 * len + 4, STD);
  if (R < 150) {
    // entry and exit, outside
    put(outS, c.s0 - 22, c.s0 + 0.25 * len, STD);
    put(outS, c.s0 + 0.5 * len, c.s1 + exitLen, STD);
  }
}

// 3) specific corners seen on the satellite / known from 2021 changes. w <= 1 m: a normal curb
//    (fills the blue strip); w > 1 m: an extra wide curb with its own white line on the outside.
const special = JSON.parse(fs.readFileSync(__dirname + '/special.json'));
for (const sp of special) put(sp.side, sp.s0, sp.s1, sp.w > 1 ? sp.w : STD, sp.h ?? 0.03);
const block = JSON.parse(fs.readFileSync(__dirname + '/block.json')); // e.g. pit entry / exit
for (const bl of block) for (let k = Math.round(bl.s0 / DS); k <= Math.round(bl.s1 / DS); k++) if (k >= 0 && k <= NS) { wid[bl.side][k] = 0; }

// fill short gaps (< 6 m) and drop tiny pieces (< 6 m)
for (const side of ['L', 'R']) {
  const w = wid[side];
  let k = 0;
  while (k <= NS) {
    if (w[k] > 0) { k++; continue; }
    let e = k; while (e <= NS && w[e] === 0) e++;
    if (k > 0 && e <= NS && (e - k) * DS < 6) for (let q = k; q < e; q++) { w[q] = Math.min(w[k - 1], w[e]); hgt[side][q] = Math.min(hgt[side][k - 1], hgt[side][e]); }
    k = e;
  }
  k = 0;
  while (k <= NS) {
    if (w[k] === 0) { k++; continue; }
    let e = k; while (e <= NS && w[e] > 0) e++;
    if ((e - k) * DS < 6) for (let q = k; q < e; q++) w[q] = 0;
    k = e;
  }
  // smooth width changes (diagonal transitions over ~4 m), never below the normal width
  const sm = new Float32Array(NS + 1);
  for (let q = 0; q <= NS; q++) {
    if (w[q] === 0) continue;
    let acc = 0, n = 0;
    for (let d = -8; d <= 8; d++) { const r = q + d; if (r < 0 || r > NS) continue; if (w[r] > 0) { acc += w[r]; n++; } }
    sm[q] = Math.max(STD, acc / n);
  }
  wid[side] = sm;
}

// ---------- surface (ray down onto Wegdek / Randlijn / Uitloop), with the material that was hit ----------
const tris = [];
for (const name of ['Wegdek', 'Randlijn', 'Uitloop']) {
  const node = j.nodes.find(n => n.name === name);
  for (const pr of j.meshes[node.mesh].primitives) {
    const mat = j.materials[pr.material]?.name ?? '';
    const pos = readAcc(pr.attributes.POSITION), ind = readAcc(pr.indices);
    for (let t = 0; t < ind.length; t += 3) {
      const tri = [ind[t], ind[t + 1], ind[t + 2]].map(v => [pos[3 * v], pos[3 * v + 1], pos[3 * v + 2]]);
      tri.mat = mat; tri.obj = name; tris.push(tri);
    }
  }
}
const CELL = 4, grid = new Map();
const key = (x, z) => Math.floor(x / CELL) + ',' + Math.floor(z / CELL);
tris.forEach((t, i) => {
  const xs = t.map(p => p[0]), zs = t.map(p => p[2]);
  for (let gx = Math.floor(Math.min(...xs) / CELL); gx <= Math.floor(Math.max(...xs) / CELL); gx++)
    for (let gz = Math.floor(Math.min(...zs) / CELL); gz <= Math.floor(Math.max(...zs) / CELL); gz++) {
      const k = gx + ',' + gz; (grid.get(k) || grid.set(k, []).get(k)).push(i);
    }
});
/** Highest surface under (x, z) near yRef: { y, mat } or null. */
function surf(x, z, yRef) {
  let best = null;
  for (const i of grid.get(key(x, z)) || []) {
    const t = tris[i], [a, b2, c] = t;
    const d = (b2[2] - c[2]) * (a[0] - c[0]) + (c[0] - b2[0]) * (a[2] - c[2]);
    if (Math.abs(d) < 1e-12) continue;
    const l1 = ((b2[2] - c[2]) * (x - c[0]) + (c[0] - b2[0]) * (z - c[2])) / d;
    const l2 = ((c[2] - a[2]) * (x - c[0]) + (a[0] - c[0]) * (z - c[2])) / d;
    const l3 = 1 - l1 - l2;
    if (l1 < -1e-6 || l2 < -1e-6 || l3 < -1e-6) continue;
    const y = l1 * a[1] + l2 * b2[1] + l3 * c[1];
    if (Math.abs(y - yRef) > 2.5) continue; // other level (tunnel / bridge)
    // the Randlijn lies on top of the rest: prefer it when it is (almost) as high
    const score = y + (t.obj === 'Randlijn' ? 0.02 : 0);
    if (best === null || score > best.score) best = { y, mat: t.mat, score };
  }
  return best;
}
const surfY = (x, z, yRef) => surf(x, z, yRef)?.y ?? null;

// ---------- the blue strip between the two white lines, measured per 0.5 m ----------
// Default (no Randlijn found): white 0–0.15 m, blue 0.15–0.85 m, white 0.85–1.0 m from the road edge.
const BLUE = new Set(['Lijn_blauw', 'Etihad']);
const strip = { L: [], R: [] };
for (const side of ['L', 'R']) {
  const sgn = side === 'R' ? 1 : -1;
  const inn = new Float32Array(NS + 1), out = new Float32Array(NS + 1);
  for (let k = 0; k <= NS; k++) {
    inn[k] = NaN; out[k] = NaN;
    if (wid[side][k] === 0) continue;
    const f = frame(k * DS);
    let first = NaN, last = NaN;
    for (let d = -1.0; d <= 1.6; d += 0.01) {
      const [x, z] = pt(f, sgn * (f.half + d));
      const h = surf(x, z, f.y);
      if (h && BLUE.has(h.mat)) { if (isNaN(first)) first = d; last = d; }
      else if (!isNaN(first) && d - last > 0.08) break;
    }
    if (!isNaN(first) && last - first > 0.4 && last - first < 1.0) { inn[k] = first; out[k] = last; }
  }
  // median over ±2 m against jitter, default where nothing was found
  const med = (arr, k, dflt) => { const v = []; for (let d = -4; d <= 4; d++) { const x = arr[k + d]; if (x !== undefined && !isNaN(x)) v.push(x); } v.sort((a, b) => a - b); return v.length ? v[v.length >> 1] : dflt; };
  strip[side] = { inn: Float32Array.from(inn, (_, k) => med(inn, k, 0.15)), out: Float32Array.from(out, (_, k) => med(out, k, 0.85)) };
}

// ---------- geometry ----------
// curb: 5 vertices across (edge, top of ramp, middle, top of ramp, edge); white line: 2 vertices across
const pos = [], uv = [], idxs = [];      // curb (material Curb)
const lpos = [], luv = [], lidx = [];   // white line on the outside of the extra wide curbs (material Lijn_wit)
const spec = [], outl = [];
const OVER = 0.015; // curb overlaps each white line a little, so no blue shows at its edges
const LINE = 0.15;  // width of the white line
const RAMP = 0.3;   // m, edge ramp of the crown
const ENDT = 1.5;   // m, height fade at the ends
for (const side of ['L', 'R']) {
  const w = wid[side], sgn = side === 'R' ? 1 : -1, st = strip[side];
  let k = 0;
  while (k <= NS) {
    if (w[k] === 0) { k++; continue; }
    let e = k; while (e <= NS && w[e] > 0) e++;
    const s0 = k * DS, s1 = (e - 1) * DS;
    spec.push({ side, s0, s1, wmax: Math.max(...w.slice(k, e)) });
    const base = pos.length / 3; let rows = 0;
    let lbase = -1, lrows = 0;
    const inner = [], outer = [];
    const flushLine = () => {
      for (let r = 0; r < lrows - 1; r++) {
        const a = lbase + 2 * r, b2 = a + 1, c = a + 2, d = a + 3;
        if (side === 'R') lidx.push(a, b2, c, b2, d, c); else lidx.push(a, c, b2, b2, c, d);
      }
      lbase = -1; lrows = 0;
    };
    for (let q = k; q < e; q = (q === e - 1 ? e : Math.min(q + 2, e - 1))) {
      const s = q * DS, f = frame(s), H = hgt[side][q] || 0.03;
      const lat0 = st.inn[q] - OVER, stdW = st.out[q] - st.inn[q] + 2 * OVER;
      const ww = Math.max(stdW, w[q] > STD ? w[q] : 0); // normal curb = exactly the blue strip
      const endF = Math.min(1, (s - s0) / ENDT, (s1 - s) / ENDT);
      const fade = endF <= 0 ? 0 : endF * endF * (3 - 2 * endF);
      const yAt = d => { const [x, z] = pt(f, sgn * (f.half + d)); let y = surfY(x, z, f.y); if (y === null) y = surfY(...pt(f, sgn * (f.half + 0.05)), f.y) ?? f.y; return [x, y, z]; };
      const r0 = Math.min(RAMP, ww / 3);
      for (let u = 0; u < 5; u++) {
        const dl = [0, r0, ww / 2, ww - r0, ww][u], t = dl / ww;
        const [x, y, z] = yAt(lat0 + dl);
        const dEdge = Math.min(dl, ww - dl), r = Math.min(1, dEdge / RAMP), crown = r * r * (3 - 2 * r);
        pos.push(x, y + 0.006 + H * crown * fade, z);
        uv.push(t, s / 2);
      }
      rows++;
      inner.push(pt(f, sgn * (f.half + lat0))); outer.push(pt(f, sgn * (f.half + lat0 + ww)));
      // white line along the outside where the curb is wider than the strip (it then covers the Randlijn's own line)
      if (ww > stdW + 0.03) {
        if (lbase < 0) lbase = lpos.length / 3;
        for (const d of [lat0 + ww - 0.01, lat0 + ww + LINE]) { const [x, y, z] = yAt(d); lpos.push(x, y + 0.007, z); luv.push(0.5, s / 2); }
        lrows++;
      } else if (lbase >= 0) flushLine();
    }
    if (lbase >= 0) flushLine();
    for (let r = 0; r < rows - 1; r++) for (let u = 0; u < 4; u++) {
      const a = base + r * 5 + u, b2 = a + 1, c = a + 5, d = c + 1;
      // winding so the normal points up (+Y) on both sides
      if (side === 'R') idxs.push(a, b2, c, b2, d, c); else idxs.push(a, c, b2, b2, c, d);
    }
    outl.push(inner.concat(outer.reverse()));
    k = e;
  }
}
function normals(p, ix) {
  const n = new Float32Array(p.length);
  for (let t = 0; t < ix.length; t += 3) {
    const [a, b2, c] = [ix[t], ix[t + 1], ix[t + 2]];
    const ux = p[3 * b2] - p[3 * a], uy = p[3 * b2 + 1] - p[3 * a + 1], uz = p[3 * b2 + 2] - p[3 * a + 2];
    const vx = p[3 * c] - p[3 * a], vy = p[3 * c + 1] - p[3 * a + 1], vz = p[3 * c + 2] - p[3 * a + 2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    for (const v of [a, b2, c]) { n[3 * v] += nx; n[3 * v + 1] += ny; n[3 * v + 2] += nz; }
  }
  let down = 0;
  for (let v = 0; v < n.length / 3; v++) {
    const l = Math.hypot(n[3 * v], n[3 * v + 1], n[3 * v + 2]) || 1;
    n[3 * v] /= l; n[3 * v + 1] /= l; n[3 * v + 2] /= l;
    if (n[3 * v + 1] < 0) down++;
  }
  return [n, down];
}
const [nrm, down] = normals(pos, idxs);
const [lnrm, ldown] = normals(lpos, lidx);
const stdFound = ['L', 'R'].map(sd => { const a = strip[sd]; let n = 0, m = 0; for (let k = 0; k <= NS; k++) if (wid[sd][k] > 0) { n++; m += a.out[k] - a.inn[k]; } return (m / n).toFixed(3); });
console.log('corners', corners.length, 'curbs', spec.length, 'verts', pos.length / 3, 'tris', idxs.length / 3, 'line tris', lidx.length / 3, 'downNormals', down + ldown, 'mean blue width L/R', stdFound.join('/'));
const tmp = require('os').tmpdir();
fs.writeFileSync(tmp + '/corners.json', JSON.stringify(corners, null, 1));
fs.writeFileSync(tmp + '/curbs_spec.json', JSON.stringify(spec));
fs.writeFileSync(tmp + '/curbs_mesh.json', JSON.stringify({ pos, uv, idx: idxs, lpos, luv, lidx }));
fs.writeFileSync(tmp + '/curbs_outline.json', JSON.stringify(outl));

// ---------- write GLB: mesh 'Curbs' = primitive 0 (Curb) + primitive 1 (Lijn_wit) ----------
if (OUT) {
  const mesh = j.meshes[j.nodes.find(n => n.name === 'Curbs').mesh];
  const lineMat = j.materials.findIndex(m => m.name === 'Lijn_wit');
  if (lineMat < 0) throw new Error('material Lijn_wit not found');
  const parts = [
    { prim: mesh.primitives[0], p: pos, n: nrm, t: uv, i: idxs },
    { prim: mesh.primitives[1], p: lpos, n: lnrm, t: luv, i: lidx, material: lineMat },
  ];
  // accessors of the old primitives are reused (or appended); their buffer views are dropped
  const dropViews = new Set();
  for (const pa of parts) if (pa.prim) for (const a of [pa.prim.attributes.POSITION, pa.prim.attributes.NORMAL, pa.prim.attributes.TEXCOORD_0, pa.prim.indices]) dropViews.add(j.accessors[a].bufferView);
  const remap = new Map(), views = [];
  j.bufferViews.forEach((bv, i) => {
    if (dropViews.has(i)) return;
    remap.set(i, views.length); views.push({ bv, data: BIN.slice(bv.byteOffset || 0, (bv.byteOffset || 0) + bv.byteLength) });
  });
  for (const a of j.accessors) if (remap.has(a.bufferView)) a.bufferView = remap.get(a.bufferView);
  for (const im of j.images || []) if (im.bufferView !== undefined && remap.has(im.bufferView)) im.bufferView = remap.get(im.bufferView);
  const addView = (arr, target) => {
    views.push({ bv: { target }, data: Buffer.from(arr.buffer, arr.byteOffset, arr.byteLength) });
    return views.length - 1;
  };
  const setAcc = (ai, arr, type, target, withMinMax) => {
    const acc = ai === undefined ? (j.accessors.push({}), j.accessors[j.accessors.length - 1]) : j.accessors[ai];
    for (const k of Object.keys(acc)) delete acc[k];
    const comps = { VEC3: 3, VEC2: 2, SCALAR: 1 }[type];
    Object.assign(acc, { bufferView: addView(arr, target), byteOffset: 0, componentType: type === 'SCALAR' ? 5125 : 5126, count: arr.length / comps, type });
    if (withMinMax) {
      const mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
      for (let v = 0; v < arr.length; v += 3) for (let c = 0; c < 3; c++) { mn[c] = Math.min(mn[c], arr[v + c]); mx[c] = Math.max(mx[c], arr[v + c]); }
      acc.min = mn; acc.max = mx;
    }
    return j.accessors.indexOf(acc);
  };
  const prims = [];
  for (const pa of parts) {
    if (!pa.i.length) continue;
    const old = pa.prim?.attributes ?? {};
    const prim = pa.prim ? { ...pa.prim } : { mode: 4, material: pa.material };
    prim.attributes = {
      POSITION: setAcc(old.POSITION, new Float32Array(pa.p), 'VEC3', 34962, true),
      NORMAL: setAcc(old.NORMAL, pa.n, 'VEC3', 34962),
      TEXCOORD_0: setAcc(old.TEXCOORD_0, new Float32Array(pa.t), 'VEC2', 34962),
    };
    prim.indices = setAcc(pa.prim?.indices, new Uint32Array(pa.i), 'SCALAR', 34963);
    if (pa.material !== undefined) prim.material = pa.material;
    prims.push(prim);
  }
  mesh.primitives = prims;
  writeGltf(OUT, j, views);
  console.log('wrote', OUT);
}
