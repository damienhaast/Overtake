import { Vector3 } from 'three/webgpu';
import type { TrackTiming } from './track';

/** Aantal controlepunten langs de baan dat je in een ronde moet passeren (tegen afsnijden/omkeren). */
const CHECKPOINTS = 8;
/** Extra marge naast de baan voor de lijn en de controlepunten (m): over de kerbs mag. */
const MARGIN = 6;
/**
 * Track limits: een band is "buiten" als hij helemaal voorbij de witte lijn langs de baanrand is.
 * De witte lijn ligt van de baanrand (halve baanbreedte uit de middenlijn) tot ~0,2 m daarbuiten
 * (gemeten aan de Randlijn in het circuitmodel); de band is ~0,3 m breed.
 */
const WHITE_LINE = 0.2;
const TIRE_HALF_WIDTH = 0.15;
/** Hoeveel punten van de middenlijn (≈ 2 m uit elkaar) per step vooruit/achteruit gezocht worden. */
const TRACK_SEARCH = 12;

/** Hoeveel rondes de historie per baan bewaart. */
const HISTORY = 20;
/** Aantal sectoren per ronde. */
export const SECTORS = 3;

export interface LapRecord {
  time: number;
  date: string;
  /** Sectortijden (s), als alle splits gehaald zijn. */
  sectors?: number[];
}
interface Stored {
  best: number | null;
  laps: LapRecord[];
  /** Sectortijden van de beste ronde (voor de vergelijking tijdens een ronde). */
  bestLapSectors: number[] | null;
  /** Snelste tijd per sector ooit (los van de ronde). */
  bestSectors: (number | null)[];
}

/** Hoe een sectortijd zich verhoudt: snelste ooit, sneller dan in je beste ronde, of langzamer. */
export type SectorRating = 'purple' | 'green' | 'yellow' | 'invalid';

interface Gate {
  center: Vector3;
  forward: Vector3;
  right: Vector3;
  half: number;
}

/**
 * Rondetimer: start als je in rijrichting over start/finish rijdt en stopt (en start een nieuwe
 * ronde) bij de volgende keer. Een ronde telt alleen als je alle controlepunten hebt gehad. De tijd
 * is de physics-tijd (staat stil als het menu open is) en wordt binnen één step geïnterpoleerd.
 * De beste tijd en de laatste rondes worden per baan in localStorage bewaard.
 */
export class LapTimer {
  /** Tijd van de lopende ronde (s), of null (nog niet over de lijn / na een reset). */
  current: number | null = null;
  last: number | null = null;
  best: number | null;
  /** Verschil van de laatst afgeronde ronde met het record van daarvóór (s); null = eerste ronde. */
  lastDelta: number | null = null;
  /** Telt op bij iedere afgeronde ronde (voor de HUD). */
  completed = 0;
  /** Een nieuwe ronde begint (net over de lijn). */
  onStart: (() => void) | null = null;
  /** Een geldige ronde is af (tijd in s); komt vóór onStart van de volgende ronde. */
  onFinish: ((time: number) => void) | null = null;
  /** De lopende ronde vervalt (reset, achteruit over de lijn). */
  onCancel: (() => void) | null = null;

  /** Sectortijden van de lopende ronde (null = nog niet gehaald). */
  readonly sectors: (number | null)[] = new Array(SECTORS).fill(null);
  /** Beoordeling per sector van de lopende ronde. */
  readonly ratings: (SectorRating | null)[] = new Array(SECTORS).fill(null);
  /** Sectortijden en beoordeling van de vorige afgeronde ronde. */
  lastSectors: (number | null)[] = new Array(SECTORS).fill(null);
  lastRatings: (SectorRating | null)[] = new Array(SECTORS).fill(null);
  /** Verschil bij de laatste split (tussentijd t.o.v. dezelfde split in je beste ronde); null = geen vergelijking. */
  splitDelta: number | null = null;
  /** Telt op bij iedere gehaalde split (sector 1 en 2) voor de HUD. */
  splits = 0;
  /** Lopende ronde ongeldig: met vier wielen buiten de witte lijn geweest. */
  invalid = false;
  /** Vorige afgeronde ronde was ongeldig (telt niet mee voor beste tijd, sectoren en ghost). */
  lastInvalid = false;
  /** Telt op iedere keer dat een ronde ongeldig wordt (voor de HUD). */
  invalidations = 0;
  /** Hoeveel wielen nu buiten de witte lijn staan (0..4). */
  wheelsOut = 0;
  /** Index op de middenlijn het dichtst bij de auto (-1 = onbekend, dan overal zoeken). */
  private pathIdx = -1;

  private readonly key: string;
  private readonly stored: Stored;
  private readonly checkpoints: Vector3[];
  private readonly passed = new Array<boolean>(CHECKPOINTS).fill(false);
  private prevAlong: number | null = null;
  private readonly rel = new Vector3();
  private readonly right: Vector3;
  /** Lijnen dwars over de baan waar sector 2 en 3 beginnen. */
  private readonly gates: Gate[];
  /** Sector waar je nu in zit (0..SECTORS-1). */
  private sector = 0;
  private sectorStart = 0;
  private prevGate: number | null = null;

  constructor(circuitId: string, private readonly line: TrackTiming, splits?: readonly number[]) {
    this.key = `overtake.laps.${circuitId}`;
    this.stored = load(this.key);
    this.best = this.stored.best;
    this.right = new Vector3(-line.forward.z, 0, line.forward.x);
    const n = line.path.length;
    this.checkpoints = Array.from({ length: CHECKPOINTS }, (_, k) => line.path[Math.floor(((k + 0.5) / CHECKPOINTS) * n)]);
    this.gates = buildGates(line, splits);
  }

  /** Sector waar je nu in rijdt (0..2), of -1 zonder lopende ronde. */
  get activeSector(): number {
    return this.current === null || this.sector >= SECTORS ? -1 : this.sector;
  }

  /** Tijd in de lopende sector (s), of null. */
  get sectorTime(): number | null {
    return this.current === null ? null : this.current - this.sectorStart;
  }

  /** Sectortijden van je beste ronde (null = onbekend). */
  get bestLapSectors(): readonly number[] | null {
    return this.stored.bestLapSectors;
  }

  /** Sectorrecords (snelste per sector), voor de HUD. */
  get bestSectors(): readonly (number | null)[] {
    return this.stored.bestSectors;
  }

  /** Som van de snelste sectoren: de theoretisch beste ronde (null zolang er een sector ontbreekt). */
  get idealLap(): number | null {
    const b = this.stored.bestSectors;
    return b.every((t) => t !== null) ? (b as number[]).reduce((a, t) => a + t, 0) : null;
  }

  get history(): readonly LapRecord[] {
    return this.stored.laps;
  }

  /** Na een reset of teleport: geen lopende ronde meer. */
  reset() {
    if (this.current !== null) this.onCancel?.();
    this.current = null;
    this.prevAlong = null;
    this.pathIdx = -1;
    this.passed.fill(false);
    this.clearSectors();
  }

  private clearSectors() {
    this.sector = 0;
    this.sectorStart = 0;
    this.prevGate = null;
    this.sectors.fill(null);
    this.ratings.fill(null);
    this.invalid = false;
  }

  /** Na iedere physics-step, met de positie van de auto en (voor de track limits) de wielen in wereld-space. */
  step(pos: Vector3, dt: number, wheels?: readonly Vector3[]) {
    if (this.current !== null) this.current += dt;
    if (wheels) this.checkLimits(pos, wheels);

    const half = this.line.width / 2 + MARGIN;
    for (let k = 0; k < CHECKPOINTS; k++) {
      if (!this.passed[k] && pos.distanceToSquared(this.checkpoints[k]) < half * half) this.passed[k] = true;
    }

    if (this.current !== null) this.stepGate(pos, dt);

    this.rel.subVectors(pos, this.line.center);
    const along = this.rel.dot(this.line.forward);
    const prev = this.prevAlong;
    this.prevAlong = along;
    if (prev === null || Math.abs(this.rel.dot(this.right)) > half) return;

    if (prev < 0 && along >= 0) {
      // Fractie van deze step die al voorbij de lijn ligt: die hoort bij de nieuwe ronde.
      const after = dt * (along / (along - prev));
      if (this.current !== null && this.passed.every(Boolean)) this.finish(this.current - after);
      this.current = after;
      this.passed.fill(false);
      this.clearSectors();
      this.onStart?.();
    } else if (prev >= 0 && along < 0) {
      // Achteruit over de lijn: deze ronde telt niet meer.
      this.reset();
      this.prevAlong = along;
    }
  }

  /** Track limits: alle wielen voorbij de witte lijn = deze ronde telt niet. */
  private checkLimits(pos: Vector3, wheels: readonly Vector3[]) {
    const p = this.line.path;
    const n = p.length;
    // Dichtstbijzijnde punt van de middenlijn: rond het vorige zoeken (of overal na een reset).
    let best = Infinity;
    let bi = 0;
    const from = this.pathIdx < 0 ? 0 : this.pathIdx - TRACK_SEARCH;
    const count = this.pathIdx < 0 ? n : 2 * TRACK_SEARCH + 1;
    for (let k = 0; k < count; k++) {
      const i = (((from + k) % n) + n) % n;
      const dx = p[i].x - pos.x, dz = p[i].z - pos.z;
      const d = dx * dx + dz * dz;
      if (d < best) { best = d; bi = i; }
    }
    this.pathIdx = bi;
    const a = p[(bi - 2 + n) % n], b = p[(bi + 2) % n];
    let tx = b.x - a.x, tz = b.z - a.z;
    const l = Math.hypot(tx, tz) || 1;
    tx /= l; tz /= l;
    const limit = this.line.widths[bi] / 2 + WHITE_LINE + TIRE_HALF_WIDTH;
    let out = 0;
    for (const w of wheels) {
      const lat = Math.abs((w.x - p[bi].x) * -tz + (w.z - p[bi].z) * tx);
      if (lat > limit) out++;
    }
    this.wheelsOut = out;
    if (out === wheels.length && wheels.length > 0 && this.current !== null && !this.invalid) {
      this.invalid = true;
      this.invalidations++;
      // De sector waarin het gebeurde telt ook niet meer.
      for (let k = 0; k < SECTORS; k++) if (this.sectors[k] === null) this.ratings[k] = 'invalid';
    }
  }

  /** Over de lijn van de volgende sector (alleen vooruit, binnen de baan)? */
  private stepGate(pos: Vector3, dt: number) {
    const gate = this.gates[this.sector];
    if (!gate) return;
    this.rel.subVectors(pos, gate.center);
    const along = this.rel.dot(gate.forward);
    const prev = this.prevGate;
    this.prevGate = along;
    // Alleen vlak bij de lijn tellen (het circuit kan elders terugkomen langs dezelfde lijn).
    if (prev === null || Math.abs(this.rel.dot(gate.right)) > gate.half || Math.abs(along) > 30) return;
    if (prev < 0 && along >= 0) {
      const at = this.current! - dt * (along / (along - prev));
      this.closeSector(at);
      this.prevGate = null;
    }
  }

  /** Sector afsluiten op rondetijd `at`. */
  private closeSector(at: number) {
    const k = this.sector;
    const t = at - this.sectorStart;
    this.sectors[k] = t;
    this.ratings[k] = this.invalid ? 'invalid' : this.rate(k, t);
    const ref = this.stored.bestLapSectors;
    if (k < SECTORS - 1) {
      this.splitDelta = ref && !this.invalid ? at - ref.slice(0, k + 1).reduce((a, x) => a + x, 0) : null;
      this.splits++;
    }
    this.sector = k + 1;
    this.sectorStart = at;
  }

  private rate(k: number, t: number): SectorRating {
    const rec = this.stored.bestSectors[k];
    if (rec === null || t < rec) return 'purple';
    const ref = this.stored.bestLapSectors?.[k];
    return ref === undefined || t < ref ? 'green' : 'yellow';
  }

  private finish(time: number) {
    // Laatste sector sluiten (alleen als de eerdere splits gehaald zijn, anders klopt hij niet).
    const complete = this.sector === SECTORS - 1;
    if (complete) this.closeSector(time);
    this.lastInvalid = this.invalid;
    if (this.invalid) {
      // Ongeldige ronde: wel tonen, maar geen record, geen ghost, niet bewaren.
      this.lastSectors = this.sectors.slice();
      this.lastRatings = this.ratings.slice();
      this.last = time;
      this.lastDelta = null;
      this.completed++;
      return;
    }
    const sectors = complete ? (this.sectors as number[]).slice() : null;
    this.lastSectors = this.sectors.slice();
    this.lastRatings = this.ratings.slice();
    if (sectors) {
      sectors.forEach((t, k) => {
        const rec = this.stored.bestSectors[k];
        if (rec === null || t < rec) this.stored.bestSectors[k] = t;
      });
    }
    if (sectors && (this.best === null || time < this.best)) this.stored.bestLapSectors = sectors;
    else if (!sectors && (this.best === null || time < this.best)) this.stored.bestLapSectors = null;

    this.last = time;
    this.lastDelta = this.best === null ? null : time - this.best;
    if (this.best === null || time < this.best) this.best = time;
    this.completed++;
    this.onFinish?.(time);
    this.stored.best = this.best;
    this.stored.laps.unshift({ time, date: new Date().toISOString(), ...(sectors ? { sectors } : {}) });
    this.stored.laps.length = Math.min(this.stored.laps.length, HISTORY);
    try {
      localStorage.setItem(this.key, JSON.stringify(this.stored));
    } catch {
      /* opslag vol of geblokkeerd: dan alleen deze sessie */
    }
  }
}

function load(key: string): Stored {
  try {
    const s = JSON.parse(localStorage.getItem(key) ?? 'null') as Partial<Stored> | null;
    const nums = (a: unknown) => Array.isArray(a) && a.length === SECTORS && a.every((t) => typeof t === 'number');
    return {
      best: typeof s?.best === 'number' ? s.best : null,
      laps: Array.isArray(s?.laps) ? s.laps.filter((l) => typeof l?.time === 'number') : [],
      bestLapSectors: nums(s?.bestLapSectors) ? (s!.bestLapSectors as number[]) : null,
      bestSectors: Array.isArray(s?.bestSectors) && s.bestSectors.length === SECTORS
        ? s.bestSectors.map((t) => (typeof t === 'number' ? t : null))
        : new Array(SECTORS).fill(null),
    };
  } catch {
    return { best: null, laps: [], bestLapSectors: null, bestSectors: new Array(SECTORS).fill(null) };
  }
}

/**
 * De lijnen waar sector 2 en 3 beginnen, op `splits` meter langs de middenlijn (zonder: de baan in
 * drieën). Richting uit de middenlijn rond dat punt.
 */
function buildGates(line: TrackTiming, splits?: readonly number[]): Gate[] {
  const p = line.path;
  const dist = [0];
  for (let i = 1; i < p.length; i++) dist.push(dist[i - 1] + Math.hypot(p[i].x - p[i - 1].x, p[i].z - p[i - 1].z));
  const total = dist[dist.length - 1];
  const at = splits?.length === SECTORS - 1 ? splits : Array.from({ length: SECTORS - 1 }, (_, k) => ((k + 1) / SECTORS) * total);
  return at.map((d) => {
    let i = dist.findIndex((x) => x >= d);
    if (i < 0) i = p.length - 1;
    const a = p[Math.max(0, i - 3)], b = p[Math.min(p.length - 1, i + 3)];
    const forward = b.clone().sub(a).setY(0).normalize();
    return {
      center: p[i].clone(),
      forward,
      right: new Vector3(-forward.z, 0, forward.x),
      half: line.widths[i] / 2 + MARGIN,
    };
  });
}

/** 83.4567 → "1:23.457" */
export function formatLap(t: number | null) {
  if (t === null) return '–:––.–––';
  const ms = Math.round(t * 1000);
  const m = Math.floor(ms / 60000);
  const s = (ms % 60000) / 1000;
  return `${m}:${s.toFixed(3).padStart(6, '0')}`;
}

/** 23.4567 → "23.457", 83.4 → "1:23.400" */
export function formatSector(t: number | null) {
  if (t === null) return '––.–––';
  return t < 60 ? t.toFixed(3) : formatLap(t);
}

/** +0.123 / −0.456 */
export function formatDelta(d: number) {
  return `${d < 0 ? '−' : '+'}${Math.abs(d).toFixed(3)}`;
}
