import { BufferAttribute, BufferGeometry, Color, DoubleSide, DynamicDrawUsage, Group, Mesh, MeshStandardMaterial, Vector3 } from 'three/webgpu';
import { RACING_LINE } from '../config';
import type { TrackTiming } from './track';
import { speedProfile } from './racingLineSolver';
import { baseLine, lineCacheKey, lineCarModel } from './racingLineModel';

/**
 * Ideale lijn: 3D-pijlen op het asfalt, alleen een stuk vóór de auto (in- en uitvagend), die laten
 * zien waar je op de baan rijdt (buitenkant → apex → buitenkant) en wat je doet: gas (groen),
 * gas los / vasthouden door de bocht (geel) of remmen (rood).
 *
 * 1. Lijn (racingLineSolver.ts): eerst zo min mogelijk kromming binnen de baan; daarna in een
 *    Web Worker geoptimaliseerd op rondetijd (late apex in langzame bochten). De uitkomst wordt per
 *    baan + instellingen bewaard, dus alleen de eerste keer duurt dat een paar seconden.
 * 2. Snelheid: per punt de bochtsnelheid uit grip + downforce (met lastgevoeligheid en hoogte:
 *    kom = meer grip, heuveltop = minder), daarna optrekken (tractie, vermogen) en remmen (grip of
 *    remkoppel, wat het eerst op is), met grip-cirkel: remmen loopt af tot in de bocht.
 * 3. Kleur live op jouw snelheid: ben je bij een pijl sneller dan de doelsnelheid daar (die de
 *    remcurve al bevat), dan is hij rood = nu remmen. Harder rijden = eerder rood; rustiger rijden
 *    = later. Rood begint `brakeLead` s eerder (remdruk opbouwen). Anders groen of geel.
 */
export interface RacingLine {
  object: Group;
  /** Snelheid (m/s) per punt van de lijn, in rijrichting vanaf start/finish. */
  speeds: Float32Array;
  points: Vector3[];
  /** Voorspelde rondetijd (s) van het snelheidsprofiel. */
  lapTime: number;
  /** Alleen pijlen rond de bochten (remzone, bocht, uitkomen); op de rechte stukken niets. */
  cornersOnly: boolean;
  /** Klaar als de op rondetijd geoptimaliseerde lijn er is (of het optimaliseren mislukte). */
  ready: Promise<void>;
  /** Elk frame: pijlen vóór de auto tonen en kleuren op de huidige snelheid (m/s). */
  update(carPos: Vector3, carSpeed: number): void;
  dispose(): void;
}

export function createRacingLine(timing: TrackTiming, surfaces: Mesh[]): RacingLine | null {
  const center = timing.path;
  const n = center.length;
  if (n < 30) return null;

  const line = baseLine(center, timing.widths);
  const height = surfaceSampler(surfaces);
  const model = lineCarModel();
  const material = new MeshStandardMaterial({
    vertexColors: true,
    transparent: true,
    roughness: 0.35,
    metalness: 0,
    side: DoubleSide,
    // licht een beetje van zichzelf (ook 's nachts leesbaar); de zijkanten blijven door de belichting 3D
    emissive: 0xffffff,
    emissiveIntensity: 0.1,
  });
  const object = new Group();
  object.name = 'racingLine';

  /** Alles wat van de ligging van de lijn afhangt (opnieuw bij de geoptimaliseerde lijn). */
  const build = (off: ArrayLike<number>) => {
    const points: Vector3[] = [];
    for (let i = 0; i < n; i++) {
      const x = center[i].x + line.normals[i].x * off[i], z = center[i].z + line.normals[i].z * off[i];
      points.push(new Vector3(x, height(x, z, center[i].y) ?? center[i].y, z));
    }
    const { speed, vFwd, ds, lapTime } = speedProfile(points, model);
    // Wat de lijn zelf doet per punt (bij de doelsnelheid): 0 = gas, 1 = los/vasthouden, 2 = remmen
    const phase = new Uint8Array(n);
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      const a = (speed[j] * speed[j] - speed[i] * speed[i]) / (2 * ds[i]);
      // remmen = waar de remcurve de snelheid omlaag haalde (luchtweerstand bij gas los telt niet)
      if (speed[i] < vFwd[i] - 0.3) phase[i] = 2;
      else if (a > 0.6 || speed[i] > model.vTop - 1) phase[i] = 0;
      else phase[i] = 1;
    }
    // Bochtzone: waar de lijn remt of gas loslaat, plus aanloop en uitkomen (punten van ~2 m).
    const { before, after } = RACING_LINE.cornerZone;
    const inCorner = new Uint8Array(n);
    for (let i = 0; i < n; i++) {
      if (phase[i] === 0) continue;
      for (let k = -Math.round(before / 2); k <= Math.round(after / 2); k++) inCorner[(i + k + n) % n] = 1;
    }
    // afstand langs de lijn (m) vanaf start/finish
    const cum = new Float64Array(n + 1);
    for (let i = 0; i < n; i++) cum[i + 1] = cum[i] + ds[i];
    const chevrons = buildChevrons(points, height, material);
    return { points, speed, phase, inCorner, cum, total: cum[n], chevrons, lapTime };
  };

  const cacheKey = lineCacheKey(center, timing.widths);
  let cached: number[] | null = null;
  try {
    const raw = localStorage.getItem(cacheKey);
    if (raw) cached = JSON.parse(raw) as number[];
    if (cached && cached.length !== n) cached = null;
  } catch {
    cached = null;
  }
  let L = build(cached ?? line.off);
  object.add(L.chevrons.mesh);

  // ---- Per frame: alleen pijlen vóór de auto, in- en uitvagend, gekleurd op jouw snelheid ----
  const { fadeIn, near, far, fadeOut, opacity, tolerance, slack, lookAhead, brakeLead } = RACING_LINE.view;
  const cols = RACING_LINE.colors;
  const cGas = new Color(cols.throttle), cCoast = new Color(cols.coast), cBrake = new Color(cols.brake);
  const tmp = new Color();
  const shown = new Set<number>();
  const now = new Set<number>();
  let carIdx = -1;

  /** Dichtstbijzijnde punt van de lijn (eerst rond de vorige plek, anders overal). */
  const locate = (p: Vector3) => {
    const pts = L.points;
    const d2 = (i: number) => (pts[i].x - p.x) ** 2 + (pts[i].z - p.z) ** 2 + ((pts[i].y - p.y) * 3) ** 2;
    let best = -1, bestD = Infinity;
    if (carIdx >= 0) {
      for (let k = -60; k <= 60; k++) {
        const i = (carIdx + k + n) % n, d = d2(i);
        if (d < bestD) { bestD = d; best = i; }
      }
    }
    if (best < 0 || bestD > 30 * 30) {
      for (let i = 0; i < n; i++) {
        const d = d2(i);
        if (d < bestD) { bestD = d; best = i; }
      }
    }
    return best;
  };

  const update = (carPos: Vector3, carSpeed: number) => {
    if (!object.visible) return;
    const { chevrons, cum, total, speed, phase, inCorner } = L;
    carIdx = locate(carPos);
    const v = Math.max(0, carSpeed);
    const farD = Math.max(far, v * lookAhead);
    const fadeD = Math.max(fadeOut, farD * 0.45);
    const lead = v * brakeLead; // m: remdruk opbouwen kost tijd, dus rood iets eerder
    now.clear();
    for (let c = 0; c < chevrons.at.length; c++) {
      const i = chevrons.at[c];
      const d = (cum[i] - cum[carIdx] + total) % total; // meters vóór de auto
      if (d < near || d > farD) continue;
      const alpha = opacity * Math.min(1, (d - near) / fadeIn) * Math.min(1, (farD - d) / fadeD);
      if (alpha <= 0.005) continue;
      // Rijd je met deze snelheid door tot hier (+ remopbouw), ben je dan te snel? Dan nu remmen.
      // De doelsnelheid bevat de remcurve al, dus de eerste rode pijl ligt op jouw rempunt:
      // harder rijden = eerder rood, rustiger rijden = later (of geen) rood.
      let j = i;
      for (let k = 0; k < 40 && (cum[j] - cum[i] + total) % total < lead; k++) j = (j + 1) % n;
      const over = v - Math.min(speed[i], speed[j]);
      // alleen-bochten: rechte stukken overslaan, behalve als je daar al moet remmen
      if (api.cornersOnly && !inCorner[i] && over <= tolerance) continue;
      if (over > tolerance) tmp.copy(cBrake);
      else if (phase[i] === 0) tmp.copy(cGas);
      else if (over > -slack) tmp.copy(cCoast);
      else tmp.copy(phase[i] === 2 ? cCoast : cGas).lerp(cCoast, 0.5); // ruim onder de doelsnelheid
      chevrons.paint(c, tmp, alpha);
      now.add(c);
    }
    for (const c of shown) if (!now.has(c)) chevrons.paint(c, tmp, 0);
    shown.clear();
    for (const c of now) shown.add(c);
    chevrons.color.needsUpdate = true;
  };

  /** De geoptimaliseerde lijn erin zetten (zelfde materiaal: geen nieuwe shader). */
  const swap = (off: ArrayLike<number>) => {
    const old = L;
    L = build(off);
    object.remove(old.chevrons.mesh);
    old.chevrons.mesh.geometry.dispose();
    object.add(L.chevrons.mesh);
    shown.clear();
    carIdx = -1;
    api.points = L.points;
    api.speeds = Float32Array.from(L.speed);
    api.lapTime = L.lapTime;
  };

  let worker: Worker | null = null;
  const ready = cached
    ? Promise.resolve()
    : new Promise<void>((resolve) => {
        try {
          worker = new Worker(new URL('./racingLineWorker.ts', import.meta.url), { type: 'module' });
        } catch (err) {
          console.warn('[overtake] ideale lijn: optimaliseren niet mogelijk', err);
          resolve();
          return;
        }
        const t0 = performance.now();
        worker.onmessage = (e: MessageEvent<Float32Array>) => {
          worker?.terminate();
          worker = null;
          const off = Array.from(e.data, (x) => Math.round(x * 1000) / 1000);
          try {
            // oude uitkomsten (andere instellingen) opruimen
            for (const k of Object.keys(localStorage)) if (k.startsWith('overtake.line.') && k !== cacheKey) localStorage.removeItem(k);
            localStorage.setItem(cacheKey, JSON.stringify(off));
          } catch { /* vol of geblokkeerd: dan de volgende keer opnieuw rekenen */ }
          const before = L.lapTime;
          swap(off);
          console.info(`[overtake] ideale lijn geoptimaliseerd in ${((performance.now() - t0) / 1000).toFixed(1)} s: ${fmt(before)} → ${fmt(L.lapTime)}`);
          resolve();
        };
        worker.onerror = (err) => {
          console.warn('[overtake] ideale lijn: optimaliseren mislukt', err);
          worker?.terminate();
          worker = null;
          resolve();
        };
        worker.postMessage({ center: center.map((p) => ({ x: p.x, y: p.y, z: p.z })), widths: timing.widths });
      });

  const api: RacingLine = {
    object,
    points: L.points,
    cornersOnly: false,
    speeds: Float32Array.from(L.speed),
    lapTime: L.lapTime,
    ready,
    update,
    dispose() {
      worker?.terminate();
      L.chevrons.mesh.geometry.dispose();
      material.dispose();
    },
  };
  return api;
}

const fmt = (t: number) => `${Math.floor(t / 60)}:${(t % 60).toFixed(2).padStart(5, '0')}`;

/**
 * 3D-pijlen (">" in rijrichting) langs de lijn, met dikte, elke hoek op het wegdek (helling en
 * kanteling). Eén geometrie; kleur en dekking per pijl via een RGBA-kleurattribuut (alpha 0 = weg).
 */
function buildChevrons(points: Vector3[], height: (x: number, z: number, nearY: number) => number | null, mat: MeshStandardMaterial) {
  const { every, width, length, arm, thickness, tiltDeg } = RACING_LINE.chevron;
  const cosT = Math.cos((tiltDeg * Math.PI) / 180), sinT = Math.sin((tiltDeg * Math.PI) / 180);
  const n = points.length;
  const W = width / 2, L = length / 2;
  // omtrek in (dwars, langs): punt vooraan, armen naar achter
  const outline: [number, number][] = [[0, L], [W, -L + arm], [W, -L], [0, L - arm], [-W, -L], [-W, -L + arm]];
  const quads = [[5, 0, 3, 4], [0, 1, 2, 3]];
  const pos: number[] = [];
  const at: number[] = [];
  const top: number[] = [], bot: number[] = [];
  for (let i = 0; i + every / 2 < n; i += every) {
    const p = points[i], a = points[(i - 1 + n) % n], b = points[(i + 1) % n];
    const tx = b.x - a.x, tz = b.z - a.z, l = Math.hypot(tx, tz) || 1;
    const fx = tx / l, fz = tz / l, rx = -fz, rz = fx;
    top.length = bot.length = 0;
    for (const [s, f] of outline) {
      // gekanteld rond de achterrand (f = −L): de punt komt omhoog, de dikte staat loodrecht op de pijl
      const along = (f + L) * cosT - L, up = (f + L) * sinT;
      const gx = p.x + rx * s - fx * L, gz = p.z + rz * s - fz * L; // achterrand op het wegdek
      const y0 = (height(gx, gz, p.y) ?? p.y) + RACING_LINE.lift;
      const x = p.x + rx * s + fx * along, z = p.z + rz * s + fz * along, y = y0 + up;
      bot.push(x, y, z);
      top.push(x - fx * sinT * thickness, y + cosT * thickness, z - fz * sinT * thickness);
    }
    const tri = (A: number[], ia: number, B: number[], ib: number, C: number[], ic: number) =>
      pos.push(A[ia * 3], A[ia * 3 + 1], A[ia * 3 + 2], B[ib * 3], B[ib * 3 + 1], B[ib * 3 + 2], C[ic * 3], C[ic * 3 + 1], C[ic * 3 + 2]);
    for (const [q0, q1, q2, q3] of quads) {
      tri(top, q0, top, q2, top, q1);
      tri(top, q0, top, q3, top, q2);
    }
    for (let k = 0; k < outline.length; k++) {
      const k2 = (k + 1) % outline.length;
      tri(bot, k, top, k2, top, k);
      tri(bot, k, bot, k2, top, k2);
    }
    at.push(i);
  }
  const perChevron = pos.length / 3 / at.length;
  const geo = new BufferGeometry();
  geo.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
  const color = new BufferAttribute(new Float32Array((pos.length / 3) * 4), 4);
  color.setUsage(DynamicDrawUsage);
  geo.setAttribute('color', color);
  geo.computeVertexNormals();
  geo.computeBoundingSphere();
  const mesh = new Mesh(geo, mat);
  mesh.name = 'racingLineChevrons';
  mesh.renderOrder = 3;
  mesh.frustumCulled = false;
  const arr = color.array as Float32Array;
  return {
    mesh,
    at,
    color,
    paint(c: number, col: Color, alpha: number) {
      for (let k = c * perChevron, end = k + perChevron; k < end; k++) {
        arr[k * 4] = col.r;
        arr[k * 4 + 1] = col.g;
        arr[k * 4 + 2] = col.b;
        arr[k * 4 + 3] = alpha;
      }
    },
  };
}

/**
 * Hoogte van het wegdek op (x, z): verticale straal tegen de driehoeken van de gegeven meshes,
 * via een raster van 8 m (anders duizenden stralen × honderdduizenden driehoeken). Bij meerdere
 * treffers wint de hoogste binnen 1,5 m van `nearY` (curb boven het asfalt; tunnel of brug vallen
 * erbuiten), anders de dichtstbijzijnde.
 */
function surfaceSampler(meshes: Mesh[]) {
  const CELL = 8;
  const tris: number[] = [];
  const v = new Vector3();
  for (const m of meshes) {
    m.updateMatrixWorld(true);
    const p = m.geometry.attributes.position;
    const index = m.geometry.index;
    const count = index ? index.count : p.count;
    for (let i = 0; i < count; i++) {
      v.fromBufferAttribute(p, index ? index.getX(i) : i).applyMatrix4(m.matrixWorld);
      tris.push(v.x, v.y, v.z);
    }
  }
  const grid = new Map<number, number[]>();
  const key = (cx: number, cz: number) => (cx + 32768) * 65536 + (cz + 32768);
  for (let t = 0; t < tris.length; t += 9) {
    const minX = Math.min(tris[t], tris[t + 3], tris[t + 6]), maxX = Math.max(tris[t], tris[t + 3], tris[t + 6]);
    const minZ = Math.min(tris[t + 2], tris[t + 5], tris[t + 8]), maxZ = Math.max(tris[t + 2], tris[t + 5], tris[t + 8]);
    for (let cx = Math.floor(minX / CELL); cx <= Math.floor(maxX / CELL); cx++)
      for (let cz = Math.floor(minZ / CELL); cz <= Math.floor(maxZ / CELL); cz++) {
        const k = key(cx, cz);
        let list = grid.get(k);
        if (!list) grid.set(k, (list = []));
        list.push(t);
      }
  }
  return (x: number, z: number, nearY: number): number | null => {
    const list = grid.get(key(Math.floor(x / CELL), Math.floor(z / CELL)));
    if (!list) return null;
    let best: number | null = null;
    for (const t of list) {
      const ax = tris[t], ay = tris[t + 1], az = tris[t + 2];
      const bx = tris[t + 3], by = tris[t + 4], bz = tris[t + 5];
      const cx = tris[t + 6], cy = tris[t + 7], cz = tris[t + 8];
      const d = (bz - cz) * (ax - cx) + (cx - bx) * (az - cz);
      if (Math.abs(d) < 1e-9) continue;
      const l1 = ((bz - cz) * (x - cx) + (cx - bx) * (z - cz)) / d;
      const l2 = ((cz - az) * (x - cx) + (ax - cx) * (z - cz)) / d;
      const l3 = 1 - l1 - l2;
      if (l1 < -1e-4 || l2 < -1e-4 || l3 < -1e-4) continue;
      const y = l1 * ay + l2 * by + l3 * cy;
      const near = Math.abs(y - nearY) < 1.5;
      if (best === null) best = y;
      else if (near && (Math.abs(best - nearY) >= 1.5 || y > best)) best = y;
      else if (!near && Math.abs(best - nearY) >= 1.5 && Math.abs(y - nearY) < Math.abs(best - nearY)) best = y;
    }
    return best;
  };
}
