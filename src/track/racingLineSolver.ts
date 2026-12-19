/**
 * Rekenwerk van de ideale lijn, zonder three.js (ook los te draaien in Node voor het ijken):
 *  1. solveLine: de lijn over de baan (zo min mogelijk kromming, met late apex in langzame bochten)
 *  2. speedProfile: doelsnelheid per punt uit een eenvoudig model van de auto (grip met downforce
 *     en lastgevoeligheid, remkoppel, vermogen, luchtweerstand, grip-cirkel, hoogteverschil)
 */

export interface P3 { x: number; y: number; z: number }

const G = 9.81;

export interface LineParams {
  /** Afstand van het midden van de auto tot de asfaltrand (m). */
  edgeMargin: number;
  /** Macht van de puntafstand in het gewicht van de kromming (hoger = ruimere bochten). */
  curvatureWeight: number;
  /**
   * Extra gewicht op plekken met veel kromming (macht van de kromming, 0 = uit). Zonder dit
   * minimaliseert de lijn de kwadratensom van de kromming: die smeert een bocht uit over het rechte
   * stuk ervoor en erna en raakt in korte 90°-bochten de apex niet. Met gewicht ∝ kromming^p telt de
   * scherpste plek het zwaarst (richting "zo groot mogelijke straal"): buiten → apex → buiten.
   */
  curvaturePower?: number;
}

/** Lijn met minimale kromming binnen de baan; geeft de zijdelingse verschuiving per punt (m). */
export function solveLine(center: P3[], widths: number[], p: LineParams) {
  const n = center.length;
  const normals: { x: number; z: number }[] = [];
  for (let i = 0; i < n; i++) {
    const a = center[(i - 1 + n) % n], b = center[(i + 1) % n];
    const tx = b.x - a.x, tz = b.z - a.z;
    const l = Math.hypot(tx, tz) || 1;
    normals.push({ x: -tz / l, z: tx / l });
  }
  const bound = widths.map((w) => Math.max(0, w / 2 - p.edgeMargin));
  const off = new Float64Array(n);
  const X = new Float64Array(n), Z = new Float64Array(n);
  const place = (i: number) => {
    X[i] = center[i].x + normals[i].x * off[i];
    Z[i] = center[i].z + normals[i].z * off[i];
  };
  for (let i = 0; i < n; i++) place(i);
  // Gewogen bi-Laplace: minimaliseert Σ w·|P₋₁ − 2P + P₊₁|². Met w = h^-k (h = puntafstand van de
  // huidige lijn) telt de echte kromming per meter en weegt de krapste bocht het zwaarst.
  const w = new Float64Array(n);
  const kap = new Float64Array(n);
  const power = p.curvaturePower ?? 0;
  for (const [step, iters] of [[32, 150], [16, 200], [8, 250], [4, 300], [2, 300], [1, 300]]) {
    for (let it = 0; it < iters; it++) {
      if (it % 5 === 0) {
        let kSum = 0;
        for (let i = 0; i < n; i++) {
          const a = (i - step + n) % n, c = (i + step) % n;
          const h = (Math.hypot(X[i] - X[a], Z[i] - Z[a]) + Math.hypot(X[c] - X[i], Z[c] - Z[i])) / 2;
          w[i] = Math.pow(Math.max(h, 0.05), -p.curvatureWeight);
          if (power) {
            kap[i] = Math.hypot(X[a] - 2 * X[i] + X[c], Z[a] - 2 * Z[i] + Z[c]) / Math.max(h * h, 0.01);
            kSum += kap[i];
          }
        }
        if (power) {
          const kMean = kSum / n || 1;
          // licht gladgestreken, zodat het gewicht niet per punt springt
          for (let i = 0; i < n; i++) {
            const k = (kap[(i - step + n) % n] + 2 * kap[i] + kap[(i + step) % n]) / 4;
            w[i] *= Math.pow(k / kMean + 0.05, power);
          }
        }
      }
      for (let i = 0; i < n; i++) {
        const m1 = (i - step + n) % n, p1 = (i + step) % n;
        const m2 = (i - 2 * step + 2 * n) % n, p2 = (i + 2 * step) % n;
        const wa = w[m1], wb = w[i], wc = w[p1], sum = wa + 4 * wb + wc;
        const tx = (wa * (2 * X[m1] - X[m2]) + 2 * wb * (X[m1] + X[p1]) + wc * (2 * X[p1] - X[p2])) / sum;
        const tz = (wa * (2 * Z[m1] - Z[m2]) + 2 * wb * (Z[m1] + Z[p1]) + wc * (2 * Z[p1] - Z[p2])) / sum;
        const target = (tx - center[i].x) * normals[i].x + (tz - center[i].z) * normals[i].z;
        off[i] = Math.max(-bound[i], Math.min(bound[i], off[i] + (target - off[i]) * 0.7));
        place(i);
      }
    }
  }
  return { off, normals, bound };
}

export interface CarModel {
  mass: number;
  /** ½ρ·ClA en ½ρ·CdA (N per (m/s)²). */
  downforce: number;
  drag: number;
  /** Grip van de band in de bocht en bij remmen (bij statische last, µ). */
  gripCorner: number;
  gripBrake: number;
  /** µ daalt zoveel per keer de statische last erbij (downforce): µ·(1 − s·Fdown/mg). */
  loadSensitivity: number;
  /** Grootste remvertraging van het remsysteem zelf (m/s², zonder luchtweerstand). */
  brakeLimit: number;
  /** Grootste versnelling (tractie) en vermogen aan de wielen (W). */
  maxAccel: number;
  power: number;
  /** Vorm van de grip-cirkel bij gas/remmen + bocht (2 = cirkel, hoger = meer overlap). */
  combinedExponent: number;
  vTop: number;
}

/** Doelsnelheid per punt (m/s), plus de snelheid zonder remmen (voorwaartse pass) en de puntafstanden. */
export function speedProfile(points: P3[], m: CarModel) {
  const n = points.length;
  const ds = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const b = points[(i + 1) % n];
    ds[i] = Math.max(0.1, Math.hypot(b.x - points[i].x, b.z - points[i].z));
  }
  // horizontale kromming over ~±8 m (cirkel door drie punten), daarna licht gladgestreken
  const K = 4;
  const kRaw = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const a = points[(i - K + n) % n], b = points[i], c = points[(i + K) % n];
    const abx = b.x - a.x, abz = b.z - a.z, bcx = c.x - b.x, bcz = c.z - b.z, acx = c.x - a.x, acz = c.z - a.z;
    const cross = Math.abs(abx * bcz - abz * bcx);
    kRaw[i] = (2 * cross) / Math.max(1e-6, Math.hypot(abx, abz) * Math.hypot(bcx, bcz) * Math.hypot(acx, acz));
  }
  const kappa = smooth(kRaw, 2);
  // verticale kromming (1/m, + = kom/compressie: meer grip; − = heuveltop: auto wordt lichter), over ±20 m
  const KV = 10;
  const vRaw = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const a = (i - KV + n) % n, c = (i + KV) % n;
    let la = 0, lc = 0;
    for (let k = 0; k < KV; k++) { la += ds[(a + k) % n]; lc += ds[(i + k) % n]; }
    const sa = (points[i].y - points[a].y) / Math.max(1, la), sc = (points[c].y - points[i].y) / Math.max(1, lc);
    vRaw[i] = (sc - sa) / Math.max(1, (la + lc) / 2);
  }
  const kv = smooth(vRaw, 5);

  const cD = m.downforce / m.mass, dragK = m.drag / m.mass;
  /** Normaalkracht per massa (m/s²) en de grip die daarbij hoort. */
  const load = (v: number, i: number) => Math.max(0.3 * G, G + cD * v * v + v * v * Math.max(-0.08, Math.min(0.08, kv[i])));
  const mu = (base: number, v: number) => base * (1 - m.loadSensitivity * ((cD * v * v) / G));
  const latMax = (v: number, i: number) => mu(m.gripCorner, v) * load(v, i);

  const vCorner = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    // v² κ = µ(v)·N(v): oplossen met een paar vaste-punt-stappen (µ en N hangen van v af)
    let v = m.vTop;
    for (let it = 0; it < 30; it++) {
      const need = v * v * kappa[i], have = latMax(v, i);
      if (need <= have) break;
      v = Math.sqrt(have / Math.max(kappa[i], 1e-6)) * 0.5 + v * 0.5;
    }
    vCorner[i] = Math.min(m.vTop, v);
  }
  // deel van de grip dat naast de bocht overblijft voor gas/remmen (grip-"cirkel")
  const p = m.combinedExponent;
  const longShare = (v: number, i: number) => {
    const r = Math.min(1, (v * v * kappa[i]) / latMax(v, i));
    return Math.max(0.15, Math.pow(1 - Math.pow(r, p), 1 / p));
  };
  const accel = (v: number, i: number) =>
    Math.min(m.power / (m.mass * Math.max(v, 5)), m.maxAccel * longShare(v, i)) - dragK * v * v;
  const decel = (v: number, i: number) =>
    Math.min(mu(m.gripBrake, v) * load(v, i) * longShare(v, i), m.brakeLimit) + dragK * v * v;

  const vFwd = new Float64Array(n);
  let v = vCorner[0];
  for (let lap = 0; lap < 2; lap++) {
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      v = Math.min(vCorner[j], Math.sqrt(Math.max(0, v * v + 2 * ds[i] * accel(v, i))));
      vFwd[j] = v;
    }
  }
  const speed = Float64Array.from(vFwd);
  for (let lap = 0; lap < 2; lap++) {
    for (let i = n - 1; i >= 0; i--) {
      const j = (i + 1) % n;
      const vb = Math.sqrt(speed[j] * speed[j] + 2 * ds[i] * decel(speed[j], j));
      if (vb < speed[i]) speed[i] = vb;
    }
  }
  let lapTime = 0;
  for (let i = 0; i < n; i++) lapTime += (2 * ds[i]) / (speed[i] + speed[(i + 1) % n]);
  return { speed, vFwd, vCorner, ds, kappa, lapTime, decel };
}

function smooth(a: Float64Array, r: number) {
  const n = a.length, out = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    let s = 0;
    for (let k = -r; k <= r; k++) s += a[(i + k + n) % n];
    out[i] = s / (2 * r + 1);
  }
  return out;
}

export interface OptimizeParams {
  deltas: number[];
  step: number;
  bump: number;
  smoothness: number;
}

/**
 * Lijn op rondetijd: per stuurpunt een zachte bult dwars over de baan verschuiven (links of
 * rechts), houden als de rondetijd van het snelheidsprofiel daalt. Doel = rondetijd + straf op
 * knikken t.o.v. de beginlijn (anders wordt hij hoekig: het profiel strijkt de kromming glad).
 * Zo komt de apex in langzame bochten later en gaat de lijn eerder recht het gas op.
 */
export function optimizeLine(center: P3[], line: ReturnType<typeof solveLine>, model: CarModel, opt: OptimizeParams) {
  const n = center.length;
  const { normals, bound } = line;
  const base = line.off;
  const o = Float64Array.from(base);
  const P = center.map((c, i) => ({ x: c.x + normals[i].x * o[i], y: c.y, z: c.z + normals[i].z * o[i] }));
  const setP = (i: number) => {
    P[i].x = center[i].x + normals[i].x * o[i];
    P[i].z = center[i].z + normals[i].z * o[i];
  };
  const cost = () => {
    let r = 0;
    for (let i = 0; i < n; i++) {
      const a = (i - 1 + n) % n, c = (i + 1) % n;
      const d = o[c] - base[c] - 2 * (o[i] - base[i]) + o[a] - base[a];
      r += d * d;
    }
    return speedProfile(P, model).lapTime + opt.smoothness * r;
  };
  let best = cost();
  const span = opt.bump * opt.step;
  const save: number[] = [];
  for (const delta of opt.deltas) {
    for (let c = 0; c < n; c += opt.step) {
      for (const sgn of [1, -1]) {
        save.length = 0;
        for (let k = -span; k <= span; k++) {
          const i = (c + k + n) % n;
          save.push(o[i]);
          const wgt = 0.5 + 0.5 * Math.cos((Math.PI * k) / (span + 1));
          o[i] = Math.max(-bound[i], Math.min(bound[i], o[i] + sgn * delta * wgt));
          setP(i);
        }
        const t = cost();
        if (t < best - 1e-5) {
          best = t;
          break;
        }
        for (let k = -span; k <= span; k++) {
          const i = (c + k + n) % n;
          o[i] = save[k + span];
          setP(i);
        }
      }
    }
  }
  return o;
}

export interface ApexParams {
  /** Alleen bochten krapper dan deze straal (m) van de lijn. */
  maxRadius: number;
  /** Zo dicht (m) komt de lijn bij de binnenrand (binnen de randmarge van solveLine). */
  target: number;
  /** Breedtes van de verschuiving (± punten) die geprobeerd worden. */
  spans: number[];
  /** Zoveel rondetijd (s) mag het per bocht kosten. */
  maxLoss: number;
}

/**
 * Apex raken: zoek de bochten (pieken in de kromming van de lijn) waar de lijn niet tot de binnenrand
 * komt en schuif daar met een zachte bult naar binnen, tot `target` m van de rand. Het rekenmodel vindt
 * het in korte 90°-bochten vaak even snel om er een meter of drie vanaf te blijven, maar een coureur
 * raakt de apex (dat is ook het herkenbare punt van een bocht). Per bocht de breedte die de minste
 * tijd kost; alleen houden als het niet meer dan `maxLoss` s kost.
 */
export function touchApexes(center: P3[], line: ReturnType<typeof solveLine>, off: Float64Array, model: CarModel, p: ApexParams) {
  const n = center.length;
  const { normals, bound } = line;
  const o = Float64Array.from(off);
  const P = center.map((c, i) => ({ x: c.x + normals[i].x * o[i], y: c.y, z: c.z + normals[i].z * o[i] }));
  const setP = (i: number) => {
    P[i].x = center[i].x + normals[i].x * o[i];
    P[i].z = center[i].z + normals[i].z * o[i];
  };
  // getekende kromming van de lijn (+ = bocht naar de kant van de normaal)
  const K = 4;
  const curv = () => {
    const k = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      const a = P[(i - K + n) % n], b = P[i], c = P[(i + K) % n];
      const cr = (b.x - a.x) * (c.z - b.z) - (b.z - a.z) * (c.x - b.x);
      k[i] = (2 * cr) / Math.max(1e-6, Math.hypot(b.x - a.x, b.z - a.z) * Math.hypot(c.x - b.x, c.z - b.z) * Math.hypot(c.x - a.x, c.z - a.z));
    }
    return k;
  };
  const k = curv();
  const apexes: number[] = [];
  for (let i = 0; i < n; i++) {
    const a = Math.abs(k[i]);
    if (a < 1 / p.maxRadius) continue;
    let peak = true;
    for (let d = -25; d <= 25 && peak; d++) if (d && Math.abs(k[(i + d + n) % n]) > a) peak = false;
    if (peak) apexes.push(i);
  }
  let best = speedProfile(P, model).lapTime;
  const save = new Float64Array(n);
  for (const apex of apexes) {
    const side = Math.sign(k[apex]);
    // waar komt de lijn rond de apex het dichtst bij de binnenrand?
    let gap = Infinity, at = apex;
    for (let d = -15; d <= 15; d++) {
      const i = (apex + d + n) % n, g = bound[i] - side * o[i];
      if (g < gap) { gap = g; at = i; }
    }
    if (gap <= p.target + 0.1) continue;
    const amp = gap - p.target;
    save.set(o);
    let bestSpan = -1, bestT = Infinity;
    for (const span of p.spans) {
      for (let d = -span; d <= span; d++) {
        const i = (at + d + n) % n;
        const w = 0.5 + 0.5 * Math.cos((Math.PI * d) / (span + 1));
        o[i] = Math.max(-bound[i], Math.min(bound[i], save[i] + side * amp * w));
        setP(i);
      }
      const t = speedProfile(P, model).lapTime;
      if (t < bestT) { bestT = t; bestSpan = span; }
      for (let d = -span; d <= span; d++) {
        const i = (at + d + n) % n;
        o[i] = save[i];
        setP(i);
      }
    }
    if (bestSpan < 0 || bestT > best + p.maxLoss) continue;
    for (let d = -bestSpan; d <= bestSpan; d++) {
      const i = (at + d + n) % n;
      const w = 0.5 + 0.5 * Math.cos((Math.PI * d) / (bestSpan + 1));
      o[i] = Math.max(-bound[i], Math.min(bound[i], save[i] + side * amp * w));
      setP(i);
    }
    best = Math.min(best, bestT);
  }
  return o;
}
