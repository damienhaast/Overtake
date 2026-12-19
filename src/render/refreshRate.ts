/** Meetvenster (ms). */
const WINDOW = 500;
const MIN_FRAMES = 8;
/** Zoveel vensters op rij hetzelfde voordat een al bekende snelheid verandert. */
const CONFIRM = 3;
/** Gangbare schermsnelheden (Hz): een meting die er vlak naast zit, wordt hierop afgerond. */
const RATES = [48, 50, 60, 72, 75, 90, 100, 120, 144, 160, 165, 170, 180, 200, 240, 280, 300, 360, 480, 500, 540];

/**
 * Verversingssnelheid van het scherm waar het venster op staat. Een browser geeft die niet door, dus
 * we meten de kortste tijd tussen twee frames. Dat begint al bij het laden van de pagina: op het
 * startscherm is er niets te tekenen en haalt de browser het maximum.
 *
 * Een traag spel slaat hele verversingen over, dus zijn frametijden zijn veelvouden van de echte
 * interval. Alleen een lagere snelheid die géén veelvoud is, betekent dat het scherm zelf anders staat.
 */
export class RefreshRate {
  /** Hz, of 0 als nog niet bekend. */
  hz = 0;
  private last = 0;
  private sum = 0;
  private frames: number[] = [];
  private screenKey = '';
  private candidate = 0;
  private seen = 0;
  private raf = 0;

  constructor() {
    const tick = (time: number) => {
      this.raf = requestAnimationFrame(tick);
      this.update(time);
    };
    this.raf = requestAnimationFrame(tick);
  }

  dispose() {
    cancelAnimationFrame(this.raf);
  }

  private update(time: number) {
    const dt = time - this.last;
    this.last = time;
    const s = screen as Screen & { availLeft?: number; availTop?: number };
    const key = `${s.width}x${s.height}@${devicePixelRatio}+${s.availLeft},${s.availTop}`;
    if (key !== this.screenKey) {
      // Ander scherm: frames van het vorige mogen niet meetellen.
      this.screenKey = key;
      this.hz = this.candidate = this.seen = 0;
      return this.clear();
    }
    if (dt <= 0) return;
    if (dt > 250) return this.clear(); // tab-wissel of laadhapering
    this.frames.push(dt);
    this.sum += dt;
    if (this.sum < WINDOW) return;
    if (this.frames.length >= MIN_FRAMES) this.judge(this.frames.sort((a, b) => a - b));
    this.clear();
  }

  private judge(sorted: number[]) {
    const shortest = sorted[Math.floor(sorted.length * 0.1)];
    const near = sorted.filter((dt) => Math.abs(dt - shortest) < shortest * 0.1);
    const found = snapRate((1000 * near.length) / near.reduce((a, b) => a + b, 0));
    if (this.hz === 0) {
      this.hz = found;
      return;
    }
    const ratio = this.hz / found;
    const skipping = ratio > 1 && Math.abs(ratio - Math.round(ratio)) < 0.04 * ratio;
    const steady = near.length >= sorted.length * (ratio > 1 ? 0.8 : 0.1);
    if (found === this.hz || skipping || !steady) {
      this.candidate = this.seen = 0;
      return;
    }
    this.seen = found === this.candidate ? this.seen + 1 : 1;
    this.candidate = found;
    if (this.seen < CONFIRM) return;
    this.hz = found;
    this.candidate = this.seen = 0;
  }

  private clear() {
    this.frames = [];
    this.sum = 0;
  }
}

function snapRate(hz: number) {
  const near = RATES.reduce((a, b) => (Math.abs(b - hz) < Math.abs(a - hz) ? b : a));
  return Math.abs(near - hz) < hz * 0.025 ? near : Math.round(hz);
}
