import type { Vector3 } from 'three/webgpu';

/** Zoekvenster (punten) rond de vorige plek; daarbuiten (of de eerste keer) de hele baan. */
const WINDOW = 40;

/**
 * Afstand langs de middenlijn vanaf de start/finish (m), voor racestanden. Per auto onthoudt hij
 * waar die vorige keer was, zodat zoeken goedkoop blijft.
 */
export class TrackProgress {
  readonly length: number;
  private readonly cum: Float64Array;
  private readonly hints = new Map<number, number>();

  constructor(private readonly path: readonly Vector3[]) {
    this.cum = new Float64Array(path.length + 1);
    for (let i = 1; i <= path.length; i++) {
      const a = path[i - 1], b = path[i % path.length];
      this.cum[i] = this.cum[i - 1] + Math.hypot(b.x - a.x, b.z - a.z);
    }
    this.length = this.cum[path.length];
  }

  /** Afstand (0 … length) van punt (x, z) langs de baan; `key` = welke auto (voor het zoekvenster). */
  locate(key: number, x: number, z: number): number {
    const n = this.path.length;
    const hint = this.hints.get(key);
    let best = -1, bestD = Infinity;
    const scan = (from: number, count: number) => {
      for (let k = 0; k < count; k++) {
        const i = (((from + k) % n) + n) % n;
        const p = this.path[i];
        const d = (p.x - x) ** 2 + (p.z - z) ** 2;
        if (d < bestD) [bestD, best] = [d, i];
      }
    };
    if (hint !== undefined) scan(hint - WINDOW, WINDOW * 2 + 1);
    if (hint === undefined || bestD > 30 * 30) scan(0, n);
    this.hints.set(key, best);
    // tussen dit punt en het volgende projecteren
    const a = this.path[best], b = this.path[(best + 1) % n];
    const dx = b.x - a.x, dz = b.z - a.z;
    const len2 = dx * dx + dz * dz || 1;
    const t = Math.min(1, Math.max(-1, ((x - a.x) * dx + (z - a.z) * dz) / len2));
    const s = this.cum[best] + t * Math.sqrt(len2);
    return ((s % this.length) + this.length) % this.length;
  }

  /** Punt en rijrichting (yaw) op afstand s: om een auto na een crash terug op de baan te zetten. */
  pointAt(s: number): { x: number; y: number; z: number; yaw: number } {
    const n = this.path.length;
    s = ((s % this.length) + this.length) % this.length;
    let i = 0;
    while (i < n - 1 && this.cum[i + 1] < s) i++;
    const a = this.path[i], b = this.path[(i + 1) % n];
    const t = (s - this.cum[i]) / (this.cum[i + 1] - this.cum[i] || 1);
    return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, z: a.z + (b.z - a.z) * t, yaw: Math.atan2(b.x - a.x, b.z - a.z) };
  }
}
