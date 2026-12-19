/**
 * Waar is een andere auto NU? Zijn laatste stand is altijd oud (onderweg + tussen twee berichten).
 * Uit de laatste standen volgen snelheid, versnelling (dus ook de bocht) en draaisnelheid; daarmee
 * rekenen we door tot nu. Komt er een nieuwe stand die iets afwijkt van de voorspelling, dan wordt het
 * verschil in korte tijd weggewerkt in plaats van in één sprong.
 *
 * Los van three.js, zodat het apart te testen is. Stand = STRIDE floats, zie vehicle/ghost.ts:
 * pos xyz, quat xyzw, 4 × (pos xyz, quat xyzw, rolhoek), DRS.
 */
export interface Sample {
  /** Tijd van deze stand op de gedeelde klok (s). */
  t: number;
  data: Float32Array;
}

/** Verder dan dit (s) niet vooruit rekenen: bij een haperende verbinding blijft de auto dan staan. */
const MAX_AHEAD = 0.25;
/** Tijd (s) waarin een afwijking grotendeels is weggewerkt. */
const SMOOTH = 0.07;
/** Grotere sprong (m) is een reset of teleport: meteen neerzetten. */
const SNAP = 6;
/** Snelheid over een stukje van minstens zoveel (s); korter maakt meetruis groot. */
const MIN_SPAN = 0.025;
/** Sneller (m/s) rijdt niemand: dan zat er een reset tussen. */
const MAX_SPEED = 130;
/** Meer dan dit (m/s²) haalt de auto niet; begrenst een klap of ruis. */
const MAX_ACC = 35;
const WHEEL = 7;
const PER_WHEEL = 8;
const SPIN_MOD = 2 * Math.PI * 64;

const yawOf = (d: Float32Array) => Math.atan2(2 * (d[3] * d[5] + d[6] * d[4]), 1 - 2 * (d[3] * d[3] + d[4] * d[4]));
const wrapPi = (a: number) => a - 2 * Math.PI * Math.round(a / (2 * Math.PI));

export class Predictor {
  /** Voorspelde stand (zelfde opbouw als een sample). */
  readonly out: Float32Array;
  private readonly err = [0, 0, 0, 0];
  private lastT = -Infinity;
  private lastSample: Sample | null = null;
  /** Beweging volgens de laatste standen. */
  private readonly v = [0, 0, 0];
  private readonly a = [0, 0];
  private yawRate = 0;
  private readonly spin = [0, 0, 0, 0];

  constructor(stride: number) {
    this.out = new Float32Array(stride);
  }

  /** Stand op tijd `now`; `samples` op tijdvolgorde, minstens één. */
  update(samples: readonly Sample[], now: number): Float32Array {
    const s = samples[samples.length - 1];
    const { out, err } = this;
    const dt = now - this.lastT;
    if (s !== this.lastSample) {
      const had = this.lastSample !== null && dt < 0.5;
      // Waar hij volgens de vorige standen nu zou zijn, t.o.v. de nieuwe voorspelling = af te werken verschil.
      if (had) this.extrapolate(this.lastSample!, now);
      const [x, y, z, yaw] = [out[0], out[1], out[2], yawOf(out)];
      this.lastSample = s;
      this.motion(samples);
      this.extrapolate(s, now);
      if (had) {
        err[0] += x - out[0]; err[1] += y - out[1]; err[2] += z - out[2];
        err[3] = wrapPi(err[3] + yaw - yawOf(out));
      }
      if (!had || Math.hypot(err[0], err[1], err[2]) > SNAP) err.fill(0);
    } else this.extrapolate(s, now);
    this.lastT = now;
    const k = dt > 0 && dt < 1 ? Math.exp(-dt / SMOOTH) : dt > 0 ? 0 : 1;
    for (let i = 0; i < 4; i++) err[i] *= k;
    for (let i = 0; i < 3; i++) out[i] += err[i];
    this.turn(err[3]);
    return out;
  }

  private motion(samples: readonly Sample[]) {
    const n = samples.length - 1;
    const A = samples[n];
    this.v.fill(0); this.a.fill(0); this.spin.fill(0);
    this.yawRate = 0;
    const before = (t: number, from: number) => {
      let i = from;
      while (i > 0 && t - samples[i].t < MIN_SPAN) i--;
      return i;
    };
    const ib = before(A.t, n);
    const B = samples[ib];
    const d1 = A.t - B.t;
    if (d1 < MIN_SPAN || d1 > 0.5) return;
    const { v, a } = this;
    for (let k = 0; k < 3; k++) v[k] = (A.data[k] - B.data[k]) / d1;
    if (Math.hypot(v[0], v[1], v[2]) > MAX_SPEED) return void v.fill(0);
    this.yawRate = wrapPi(yawOf(A.data) - yawOf(B.data)) / d1;
    for (let i = 0; i < 4; i++) {
      const w = WHEEL + i * PER_WHEEL + 7;
      let d = A.data[w] - B.data[w];
      if (Math.abs(d) > SPIN_MOD / 2) d -= Math.sign(d) * SPIN_MOD;
      this.spin[i] = d / d1;
    }
    const C = samples[before(B.t, ib)];
    const d2 = B.t - C.t;
    if (d2 < MIN_SPAN || d2 > 0.5) return;
    // Versnelling (remmen, gas, bocht) in het platte vlak; op en neer is vooral kerbs en vering.
    const old = [(B.data[0] - C.data[0]) / d2, (B.data[2] - C.data[2]) / d2];
    if (Math.hypot(old[0], old[1]) > MAX_SPEED) return;
    const mid = (d1 + d2) / 2;
    a[0] = (v[0] - old[0]) / mid;
    a[1] = (v[2] - old[1]) / mid;
    const size = Math.hypot(a[0], a[1]);
    if (size > MAX_ACC) { a[0] *= MAX_ACC / size; a[1] *= MAX_ACC / size; }
    // De gemeten snelheid hoort bij het midden van het stukje: bijwerken tot de laatste stand.
    const speed = Math.hypot(v[0], v[2]);
    const [vx, vz] = [v[0], v[2]];
    v[0] += (a[0] * d1) / 2;
    v[2] += (a[1] * d1) / 2;
    // Bij stilstand niet achteruit doorremmen.
    if (speed < 0.3 || v[0] * vx + v[2] * vz < 0) { v[0] = v[2] = 0; a.fill(0); }
  }

  private extrapolate(s: Sample, now: number) {
    const { out, v, a } = this;
    const h = Math.min(MAX_AHEAD, Math.max(-0.05, now - s.t));
    out.set(s.data);
    // Remmen stopt bij stilstand: niet voorbij het punt waar de snelheid nul is.
    const along = a[0] * v[0] + a[1] * v[2];
    const stop = along < 0 ? -(v[0] * v[0] + v[2] * v[2]) / along : Infinity;
    const hm = Math.min(h, stop);
    out[0] += v[0] * hm + (a[0] * hm * hm) / 2;
    out[1] += v[1] * Math.min(h, 0.1);
    out[2] += v[2] * hm + (a[1] * hm * hm) / 2;
    this.turn(this.yawRate * hm);
    for (let i = 0; i < 4; i++) out[WHEEL + i * PER_WHEEL + 7] += this.spin[i] * h;
  }

  /** Auto om de verticale as draaien (rad). */
  private turn(angle: number) {
    const q = this.out;
    const sn = Math.sin(angle / 2), c = Math.cos(angle / 2);
    const [x, y, z, w] = [q[3], q[4], q[5], q[6]];
    q[3] = c * x + sn * z; q[4] = c * y + sn * w; q[5] = c * z - sn * x; q[6] = c * w - sn * y;
  }
}

/**
 * Gedeelde klok: die van de server, gemeten met ping/pong. De meting met de kortste rondreis is de
 * beste (minste wachtrijen). Bijstellen gaat geleidelijk: een sprong zou alle auto's laten springen.
 */
export class SharedClock {
  /** Rondreis naar de server (ms), of null. */
  rtt: number | null = null;
  private pings: { rtt: number; offset: number }[] = [];
  private offset: number | null = null;
  private target = 0;
  private last = 0;

  get synced() {
    return this.offset !== null;
  }

  /** Antwoord binnen: verstuurd en ontvangen op de eigen klok, `server` op de serverklok (ms). */
  pong(sent: number, received: number, server: number) {
    const rtt = received - sent;
    if (!(rtt >= 0 && rtt < 5000)) return;
    this.pings.push({ rtt, offset: server + rtt / 2 - received });
    if (this.pings.length > 12) this.pings.shift();
    const best = this.pings.reduce((a, b) => (b.rtt < a.rtt ? b : a));
    this.rtt = best.rtt;
    this.target = best.offset;
    // De eerste metingen komen kort na elkaar: dan nog meteen overnemen.
    if (this.offset === null || this.pings.length < 5 || Math.abs(this.target - this.offset) > 250) this.offset = this.target;
  }

  /** Serverklok (ms) op eigen tijd `local` (ms, performance.now). */
  at(local: number) {
    if (this.offset === null) return null;
    const dt = Math.max(0, local - this.last);
    this.last = Math.max(this.last, local);
    const step = Math.min(1, dt / 1000) * 5; // hooguit 5 ms per seconde
    this.offset += Math.max(-step, Math.min(step, this.target - this.offset));
    return local + this.offset;
  }

  reset() {
    this.pings = [];
    this.offset = null;
    this.rtt = null;
  }
}
