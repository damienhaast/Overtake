/** Verder dan dit (× de ingestelde renderschaal) gaat de resolutie niet omlaag. */
const MIN_SCALE = 0.7;
const STEP = 0.05;
/** Meetvenster (ms). */
const WINDOW = 1000;
/** Onder dit deel van de schermsnelheid is het te traag; erboven (UP_AT) mag de resolutie weer omhoog. */
const DOWN_AT = 0.95;
const UP_AT = 0.985;
/** Na zoveel stappen omlaag nog onder GIVE_UP_AT en minder dan MIN_GAIN sneller: de resolutie is het probleem niet. */
const MAX_TRIES = 2;
const GIVE_UP_AT = 0.9;
const MIN_GAIN = 1.1;
/** Zo lang laten we een conclusie (verlagen helpt wel / niet) staan. */
const REST_MS = 5 * 60_000;

/**
 * Houdt het spel op de verversingssnelheid van het scherm. De browser tekent nooit vaker dan het
 * scherm ververst, dus die snelheid (render/refreshRate.ts) is het maximum. Haalt de videokaart hem niet, dan zakt de renderschaal in kleine
 * stappen tot het net lukt, en gaat hij weer omhoog zodra er ruimte is.
 *
 * Helpt verlagen niet (de processor of de browser is de rem), dan gaat de resolutie terug naar vol:
 * een waziger beeld zonder winst heeft geen zin. Is vol dan toch merkbaar trager (het stuk baan was
 * intussen gewoon zwaarder), dan gaat hij weer omlaag.
 */
export class FrameRateKeeper {
  enabled = true;
  /** Factor op de ingestelde renderschaal (MIN_SCALE .. 1). */
  scale = 1;
  /** Verversingssnelheid (Hz) waarop we nu sturen, 0 = nog onbekend. */
  private hz = 0;
  private last = 0;
  private sum = 0;
  private frames = 0;
  private skip = 0;
  private slow = 0;
  private good = 0;
  /** Zoveel goede vensters op rij voordat we hoger proberen; verdubbelt als hoger niet lukte. */
  private patience = 4;
  private wentUp = false;
  /** Snelheid (frames/ms) op volle schaal, vlak voor de eerste stap omlaag, en het aantal stappen sindsdien. */
  private fullRate = 0;
  private tries = 0;
  /** Terug naar vol als proef: de snelheid en schaal van daarvoor. */
  private trial: { rate: number; scale: number } | null = null;
  /** Tot dan (ms) niets doen, of juist blijven verlagen. */
  private restUntil = 0;
  private trustUntil = 0;

  constructor(private readonly apply: (scale: number) => void) {}

  /** Opnieuw beginnen op volle schaal (instellingen of venster gewijzigd). */
  reset() {
    this.fullRate = this.tries = this.slow = this.good = this.restUntil = this.trustUntil = 0;
    this.trial = null;
    this.patience = 4;
    this.wentUp = false;
    this.set(1);
  }

  /** Elk frame, met de tijd van requestAnimationFrame (ms) en de verversingssnelheid (Hz, 0 = onbekend). */
  update(time: number, hz: number) {
    const dt = time - this.last;
    this.last = time;
    if (hz !== this.hz) {
      // Ander scherm of andere snelheid: eerdere conclusies gelden niet meer.
      if (this.hz && hz) this.reset();
      if (hz) this.hz = hz;
      return this.clear();
    }
    if (!hz) return;
    // Tab-wissel of laadhapering: dit venster telt niet mee.
    if (dt <= 0 || dt > 250) return this.clear();
    this.frames++;
    this.sum += dt;
    if (this.sum < WINDOW) return;

    const rate = this.frames / this.sum;
    this.clear();
    if (this.skip > 0) this.skip--;
    else if (this.enabled) this.judge(rate, (rate * 1000) / hz, time);
  }

  private judge(rate: number, reached: number, now: number) {
    if (now < this.restUntil) return;
    if (this.trial) {
      const { rate: lowRate, scale } = this.trial;
      this.trial = null;
      if (reached >= DOWN_AT) return;
      if (rate < lowRate * 0.95) {
        this.trustUntil = now + REST_MS;
        this.set(scale);
      } else this.restUntil = now + REST_MS;
      return;
    }
    if (reached >= DOWN_AT) {
      this.slow = this.tries = 0;
      this.good = reached >= UP_AT ? this.good + 1 : 0;
      if (this.good >= 2) this.wentUp = false;
      if (this.scale < 1 && this.good >= this.patience) {
        this.wentUp = true;
        this.set(this.scale + STEP);
      }
      return;
    }
    this.good = 0;
    if (++this.slow < 2) return; // één traag venster kan een hapering zijn
    if (this.wentUp) {
      this.wentUp = false;
      this.patience = Math.min(this.patience * 2, 60);
    }
    if (this.scale === 1) this.fullRate = rate;
    if (this.tries >= MAX_TRIES && reached < GIVE_UP_AT && rate < this.fullRate * MIN_GAIN && now >= this.trustUntil) {
      this.tries = 0;
      this.trial = { rate, scale: this.scale };
      this.set(1);
      return;
    }
    this.tries++;
    // Tekentijd ~ aantal pixels = schaal², in stappen van hooguit 15%.
    this.set(this.scale * Math.max(0.85, Math.sqrt(reached)));
  }

  private set(scale: number) {
    const rounded = Math.min(1, Math.max(MIN_SCALE, Math.floor(scale / STEP + 1e-6) * STEP));
    if (Math.abs(rounded - this.scale) < 1e-6) return;
    this.scale = rounded;
    this.good = this.slow = 0;
    this.skip = 1; // het venster van de wissel zelf telt niet
    this.apply(rounded);
  }

  private clear() {
    this.frames = 0;
    this.sum = 0;
  }
}
