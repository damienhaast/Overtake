/**
 * AudioWorklet: real-time motorgeluid-synthese op de audio-thread.
 *
 * Signaalpad per sample (zie engineProfiles.ts voor de achtergrond):
 *   krukas-hoek → per cilinder een uitlaatpuls (blowdown + turbulentie) → eigen spruitstuk-waveguide
 *   → verzamelpunt → turbo/demper (laagdoorlaat) → hoofdpijp-waveguide (+ naontstekingsknallen)
 *   → + inlaatgeruis + turbofluit/flutter + rechte-tand bak
 *   → verzadiging → toonfilter → DC-filter. Alle ruis is laagdoorlaat-gefilterd (geen sis).
 *
 * Wordt gevoed via port-berichten: {type:'profile', profile} en {type:'state', rpm, throttle, speed}.
 */
import type { EngineSoundProfile } from './engineProfiles';

declare const sampleRate: number;
declare function registerProcessor(name: string, ctor: unknown): void;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
}

const TAU = Math.PI * 2;

class DelayLine {
  private buf = new Float32Array(8192);
  private w = 0;
  write(x: number) {
    this.buf[this.w] = x;
    this.w = (this.w + 1) & 8191;
  }
  /** Lees `d` samples terug (fractioneel, lineair geïnterpoleerd). */
  read(d: number) {
    const pos = this.w - d - 1;
    const i = Math.floor(pos);
    const f = pos - i;
    const a = this.buf[i & 8191];
    const b = this.buf[(i + 1) & 8191];
    return a + (b - a) * f;
  }
}

/** State-variable filter (Chamberlin), bandpass-uitgang. */
class Bandpass {
  private low = 0;
  private band = 0;
  process(x: number, freq: number, q: number) {
    const f = 2 * Math.sin((Math.PI * Math.min(freq, sampleRate / 6)) / sampleRate);
    this.low += f * this.band;
    const high = x - this.low - this.band / q;
    this.band += f * high;
    return this.band;
  }
}

const onePoleCoef = (hz: number) => 1 - Math.exp((-TAU * hz) / sampleRate);
const timeCoef = (sec: number) => 1 - Math.exp(-1 / (sampleRate * Math.max(1e-4, sec)));

class EngineProcessor extends AudioWorkletProcessor {
  private p: EngineSoundProfile | null = null;

  // Ingangen (doel) en gladgestreken waarden
  private rpmT = 0;
  private thrT = 0;
  private speedT = 0;
  private rpm = 0;
  private thr = 0;
  private speed = 0;

  // Motor
  private theta = 0; // krukas-hoek binnen de 720°-cyclus
  private lastA: number[] = [];
  private amp: number[] = [];
  private runners: DelayLine[] = [];
  private runnerLP: number[] = [];
  private collLP = 0;
  private pipe = new DelayLine();
  private pipeLP = 0;
  private time = 0;
  private turb1 = 0;
  private turb2 = 0;
  private tone1 = 0;
  private tone2 = 0;

  // Naontsteking
  private sinceLift = 10;
  private bang = 0;
  private bangThump = 0;

  // Turbo
  private boost = 0;
  private whistlePhase = 0;
  private flutter = 0;
  private flutterPhase = 0;
  private thrPeak = 0;
  private whooshBP = new Bandpass();
  private flutterBP = new Bandpass();

  // Overig
  private intakeBP = new Bandpass();
  private whinePhase = 0;
  private dcX = 0;
  private dcY = 0;

  constructor() {
    super();
    this.port.onmessage = (e: MessageEvent) => {
      const m = e.data;
      if (m.type === 'profile') this.setProfile(m.profile);
      else if (m.type === 'state') {
        this.rpmT = m.rpm;
        this.thrT = m.throttle;
        this.speedT = m.speed;
      }
    };
  }

  private setProfile(p: EngineSoundProfile) {
    this.p = p;
    const n = p.firingAngles.length;
    this.lastA = new Array(n).fill(720);
    this.amp = new Array(n).fill(0);
    this.runners = Array.from({ length: n }, () => new DelayLine());
    this.runnerLP = new Array(n).fill(0);
    if (this.rpm === 0) this.rpm = p.idleRPM;
  }

  process(_inputs: Float32Array[][], outputs: Float32Array[][]) {
    const out = outputs[0];
    const left = out[0];
    const p = this.p;
    if (!p) {
      for (const ch of out) ch.fill(0);
      return true;
    }
    const dt = 1 / sampleRate;
    const n = p.firingAngles.length;
    const ex = p.exhaust;
    const kRpm = timeCoef(0.012);
    const kThr = timeCoef(0.008);
    const kSpeed = timeCoef(0.05);
    const runnerD = ex.runnerLengths.map((l) => ((2 * l) / ex.gasSpeed) * sampleRate);
    const pipeD = ((2 * ex.pipeLength) / ex.gasSpeed) * sampleRate;
    const kPipeLP = onePoleCoef(9000 - 7500 * ex.pipeDamping);
    const kRunnerLP = onePoleCoef(7000);
    const t = p.turbo;
    const kSpool = t ? timeCoef(t.spoolTime) : 0;
    const kDecay = t ? timeCoef(t.decayTime) : 0;
    const bangDecay = Math.exp(-dt / 0.03);
    const thumpDecay = Math.exp(-dt / 0.012);
    const flutterDecay = Math.exp(-dt / 0.35);
    const driveNorm = 1 / Math.tanh(p.drive);
    const kTurb = onePoleCoef(p.pulse.turbulenceHz);
    // compenseert het energieverlies van het filter, zodat `noise` ongeveer dezelfde betekenis houdt
    const turbNorm = Math.sqrt(sampleRate / (Math.PI * p.pulse.turbulenceHz));
    const kTone = onePoleCoef(p.toneHz);

    for (let s = 0; s < left.length; s++) {
      this.time += dt;
      this.rpm += (this.rpmT - this.rpm) * kRpm;
      this.thr += (this.thrT - this.thr) * kThr;
      this.speed += (this.speedT - this.speed) * kSpeed;

      // Stationair: race-motor "hunt" een beetje
      const idle = p.idleRPM * (1 + 0.012 * Math.sin(this.time * TAU * 1.7) + 0.006 * Math.sin(this.time * TAU * 4.3));
      const rpm = Math.max(this.rpm, idle);
      const rpmN = Math.min(1, rpm / p.maxRPM);
      const thr = this.thr;

      // Gas los detecteren (voor knallen en turbo-flutter)
      if (thr > 0.3) this.sinceLift = 0;
      else this.sinceLift += dt;
      this.thrPeak = Math.max(thr, this.thrPeak - dt * 2);

      // --- Turbo -------------------------------------------------------------------------------
      let turboOut = 0;
      if (t) {
        const target = thr * Math.min(1, Math.max(0, (rpm - t.boostRPM) / (0.35 * p.maxRPM)));
        this.boost += (target - this.boost) * (target > this.boost ? kSpool : kDecay);
        if (this.thrPeak > 0.5 && thr < 0.15 && this.boost > 0.3 && this.flutter < 0.05) {
          this.flutter = t.flutterGain * this.boost;
        }
        const wf = t.whistleMinHz + (t.whistleMaxHz - t.whistleMinHz) * this.boost;
        this.whistlePhase = (this.whistlePhase + wf * dt) % 1;
        const b15 = this.boost * Math.sqrt(this.boost);
        turboOut += Math.sin(TAU * this.whistlePhase) * t.whistleGain * b15;
        turboOut += this.whooshBP.process(this.turb2 * turbNorm, 1200 + 1200 * this.boost, 1.2) * 0.015 * this.boost;
        if (this.flutter > 1e-4) {
          // compressor-surge "chatter": geblokte ruis op ~20 Hz (zacht geblokt, geen klikken)
          this.flutterPhase = (this.flutterPhase + (16 + 10 * this.flutter) * dt) % 1;
          const chop = 0.575 + 0.425 * Math.cos(TAU * this.flutterPhase);
          turboOut += this.flutterBP.process(this.turb2 * turbNorm, 900, 1.5) * this.flutter * chop;
          this.flutter *= flutterDecay;
        }
      }

      // --- Turbulentie: ruis, maar laagdoorlaat-gefilterd (geen sis) ------------------------------
      const white = Math.random() * 2 - 1;
      this.turb1 += (white - this.turb1) * kTurb;
      this.turb2 += (this.turb1 - this.turb2) * kTurb;
      const turb = this.turb2 * turbNorm;

      // --- Cilinders → spruitstuk ----------------------------------------------------------------
      this.theta += ((rpm / 60) * 360) / sampleRate;
      if (this.theta >= 720) this.theta -= 720;
      const pw = p.pulse.width;
      const eventsPerSec = (rpm / 120) * n;
      let collector = 0;
      let envSum = 0;
      for (let i = 0; i < n; i++) {
        let a = this.theta - p.firingAngles[i];
        if (a < 0) a += 720;
        if (a < this.lastA[i]) this.combustion(i, rpm, thr, eventsPerSec);
        this.lastA[i] = a;

        let pulse = 0;
        if (a < pw) {
          // Vloeiende blowdown-puls: zachte opbouw (sin²), dan uitdempen tot nul — geen klik-randen
          const u = a / pw;
          const rise = u < 0.15 ? Math.sin((Math.PI / 2) * (u / 0.15)) : 1;
          const env = rise * rise * Math.exp(-u * 3) * (1 - u) * (1 - u);
          pulse = this.amp[i] * env * (1 + p.pulse.noise * turb);
          envSum += env * this.amp[i];
        }
        const r = this.runners[i];
        this.runnerLP[i] += (r.read(runnerD[i]) - this.runnerLP[i]) * kRunnerLP;
        const y = pulse + ex.runnerReflection * this.runnerLP[i];
        r.write(y);
        collector += y;
      }

      // Turbine/demper: dempt de hoge tonen, onder boost nog wat meer
      const muff = Math.min(1, ex.muffling * (t ? 0.7 + 0.6 * this.boost : 1));
      this.collLP += (collector - this.collLP) * onePoleCoef(12000 - 10500 * muff);

      // --- Naontsteking (knallen) ----------------------------------------------------------------
      this.bang *= bangDecay;
      this.bangThump *= thumpDecay;
      const bangSig = this.bang * turb + this.bangThump;

      // --- Hoofdpijp ----------------------------------------------------------------------------
      this.pipeLP += (this.pipe.read(pipeD) - this.pipeLP) * kPipeLP;
      const z = this.collLP + bangSig + ex.pipeReflection * this.pipeLP;
      this.pipe.write(z);

      // --- Inlaat --------------------------------------------------------------------------------
      const intake =
        this.intakeBP.process(turb, p.intake.freq * (0.6 + 0.8 * rpmN), 2) *
        p.intake.gain * thr * (0.3 + 0.7 * rpmN) * Math.min(1, envSum);

      // --- Rechte-tand versnellingsbak -----------------------------------------------------------
      const spd = Math.abs(this.speed);
      this.whinePhase = (this.whinePhase + spd * p.gearWhine.hzPerMs * dt) % 1;
      const whine =
        (Math.sin(TAU * this.whinePhase) + 0.3 * Math.sin(TAU * 2 * this.whinePhase)) *
        p.gearWhine.gain * Math.min(1, spd / 12) * (0.4 + 0.6 * thr);

      // --- Eindtrap ------------------------------------------------------------------------------
      const mix = z + intake + turboOut + whine;
      const sat = Math.tanh(mix * p.drive) * driveNorm;
      // Toonfilter (12 dB/oct): afstand + carrosserie dempen de hoge tonen; vangt ook de boventonen
      // van de verzadiging af.
      this.tone1 += (sat - this.tone1) * kTone;
      this.tone2 += (this.tone1 - this.tone2) * kTone;
      const y = this.tone2 - this.dcX + 0.997 * this.dcY;
      this.dcX = this.tone2;
      this.dcY = y;
      left[s] = y * p.gain;
    }
    for (let c = 1; c < out.length; c++) out[c].set(left);
    return true;
  }

  /** Begin van een nieuwe verbrandingscyclus voor cilinder i. */
  private combustion(i: number, rpm: number, thr: number, eventsPerSec: number) {
    const p = this.p!;
    const load = p.pulse.offThrottle + (1 - p.pulse.offThrottle) * thr;
    const boostGain = 1 + 0.5 * this.boost;
    this.amp[i] = load * boostGain * (1 + p.pulse.jitter * (Math.random() * 2 - 1));

    // Naontsteking: kort na gas los op hoog toerental, kans per ontsteking = rate / ontstekingen per s
    const o = p.overrun;
    if (thr < 0.1 && rpm > o.minRPM) {
      const rate = o.rate * Math.exp(-this.sinceLift / o.fade) * Math.min(1, (rpm - o.minRPM) / 1500);
      if (Math.random() < rate / eventsPerSec) {
        const k = 0.5 + Math.random() * 0.5;
        this.bang = Math.max(this.bang, o.gain * k * 0.25);
        this.bangThump = Math.max(this.bangThump, o.gain * k * 0.6);
        this.amp[i] *= 0.2; // de knal komt in plaats van de normale (gedoofde) puls
      }
    }
  }
}

registerProcessor('engine-sound', EngineProcessor);
