import type { VehicleState } from '../physics/vehicle';
import { ENGINE, TIRES } from '../config';

/**
 * Trilfeedback (DualShock 4 / DualSense / Xbox via de Gamepad API, Android-telefoon via navigator.vibrate).
 *
 * Geen continu brommen: de controller trilt alleen als hij iets over de auto vertelt. Elk effect is
 * een eigen kanaal met een vloeiende omhullende (snel aan, zacht uit) in plaats van aan/uit-blokken:
 *  - wegdek en curbs: fijne textuur op de lichte motor, sterker naarmate de vering sneller werkt
 *  - hobbels, heuveltoppen, landingen: bonk die uitsterft (zware motor)
 *  - klappen tegen de vangrail: harde stoot, beide motoren
 *  - onderstuur (voorbanden over de piek): licht schuren; overstuur (achter): dieper grommen
 *  - blokkerende wielen: ratelen op de zware motor + linker trigger
 *  - wielspin: zoemen op de lichte motor + rechter trigger
 *  - ABS: ~12 Hz tikken (zoals het rempedaal) op de linker trigger, anders de lichte motor
 *  - tractiecontrole: snelle zachte puls op de rechter trigger
 *  - schakelen: tik (opschakelen onder gas iets harder), begrenzer: fijn zoemen
 *
 * 'dual-rumble': strongMagnitude = zware (lage) motor links, weakMagnitude = lichte (hoge) motor rechts.
 * 'trigger-rumble' (Xbox-controllers in Chromium op Windows): ook de motortjes in de triggers.
 * Elke ~30 ms een nieuw effect van ~60 ms: ze overlappen, dus geen gaten (stotteren) tussen frames,
 * en er wordt alleen opnieuw verstuurd als de mix echt verandert.
 */
const CFG = {
  sendMs: 30, // nieuw effect hooguit elke 30 ms...
  effectMs: 64, // ...van 64 ms: overlapt, dus doorlopend
  keepAliveMs: 40, // zelfde waarde: na zoveel ms toch opnieuw (anders loopt het effect af)
  attack: 0.012, // tijdconstante opbouw (s)
  release: 0.07, // tijdconstante afbouw (s)
  road: { vel: 0.35, strong: 0.06, weak: 0.22, minSpeed: 4, fullSpeed: 40 }, // gem. veersnelheid (m/s) voor vol
  bump: { start: 0.9, full: 2.8, strong: 0.6, weak: 0.18, tau: 70 }, // indrukken in m/s, uitsterven in ms
  impact: { start: 60, full: 150, strong: 0.85, weak: 0.5, tau: 140 }, // m/s² (≈ 6 g … 15 g)
  understeer: { weak: 0.2, strong: 0.04 }, // vol bij 2,5× de piekhoek
  oversteer: { weak: 0.08, strong: 0.24 },
  lock: { strong: 0.3, weak: 0.1, trigger: 0.45 }, // slip < -0,3 bij remmen
  spin: { weak: 0.16, trigger: 0.35 }, // slip > 0,2 op de aangedreven wielen
  abs: { hz: 12, weak: 0.32, trigger: 0.55 },
  tc: { hz: 18, weak: 0.08, trigger: 0.3 },
  shift: { up: { strong: 0.38, weak: 0.22, tau: 45 }, down: { strong: 0.22, weak: 0.3, tau: 35 } },
  limiter: { hz: 25, weak: 0.1 },
  handbrake: { strong: 0.2, weak: 0.08, minSpeed: 3 },
};

/** Sterkte (menu: Trillen). 0 = uit. */
export const VIBRATION_LEVELS = [
  { label: 'Uit', value: 0 },
  { label: 'Zacht', value: 0.45 },
  { label: 'Normaal', value: 0.75 },
  { label: 'Sterk', value: 1 },
] as const;
const STORE_KEY = 'overtake.vibration';

export interface HapticsInput {
  absActive: boolean;
  tcActive: boolean;
  handbrake: number; // 0..1
  brake: number; // 0..1
}

type Mix = { strong: number; weak: number; lt: number; rt: number };
type Transient = Mix & { t0: number; tau: number };
type Actuator = GamepadHapticActuator & { effects?: string[] };

const ZERO: Mix = { strong: 0, weak: 0, lt: 0, rt: 0 };

export class Haptics {
  /** Sterkte 0..1 (0 = uit), bewaard in localStorage. */
  strength = loadStrength();
  private prevVel: [number, number, number] | null = null;
  private prevSusp: number[] = [];
  private prevGear: number | null = null;
  private road = 0; // afgevlakte wegdektextuur
  private transients: Transient[] = [];
  private env: Mix = { ...ZERO };
  private sent: Mix = { ...ZERO };
  private lastSend = 0;
  private lastPhone = 0;
  private active = false;
  private readonly phone = typeof navigator.vibrate === 'function' && matchMedia('(pointer: coarse)').matches;

  get enabled() {
    return this.strength > 0;
  }

  setStrength(v: number) {
    this.strength = v;
    try {
      localStorage.setItem(STORE_KEY, String(v));
    } catch {
      /* negeren */
    }
    if (v <= 0) this.stop();
  }

  update(s: VehicleState, dt: number, aids: HapticsInput) {
    if (!this.enabled || dt <= 0) return this.stop();
    const now = performance.now();
    const speed = Math.abs(s.forwardSpeed);
    const speedK = clamp01((speed - CFG.road.minSpeed) / (CFG.road.fullSpeed - CFG.road.minSpeed));

    // ---- Vering: wegdek (gemiddelde veersnelheid) en hobbels (snelste indrukken) ----
    let compress = 0;
    let suspVel = 0;
    let onGround = 0;
    s.wheels.forEach((w, i) => {
      const prev = this.prevSusp[i];
      if (prev !== undefined) {
        const v = (prev - w.suspensionLength) / dt;
        compress = Math.max(compress, v);
        if (w.contact) suspVel += Math.abs(v);
      }
      if (w.contact) onGround++;
      this.prevSusp[i] = w.suspensionLength;
    });
    suspVel /= Math.max(1, onGround);
    // Kort afvlakken: één frame ruis geeft geen tik, een curb (veel frames) wel.
    this.road += (Math.min(1, suspVel / CFG.road.vel) - this.road) * (1 - Math.exp(-dt / 0.05));

    const bump = clamp01((compress - CFG.bump.start) / (CFG.bump.full - CFG.bump.start));
    if (bump > 0.02) this.kick({ strong: CFG.bump.strong * bump, weak: CFG.bump.weak * bump, lt: 0, rt: 0 }, CFG.bump.tau, now);

    // ---- Klap: snelheidssprong groter dan de auto zelf kan remmen/accelereren ----
    if (this.prevVel) {
      const a = Math.hypot(s.vel[0] - this.prevVel[0], s.vel[1] - this.prevVel[1], s.vel[2] - this.prevVel[2]) / dt;
      const hit = clamp01((a - CFG.impact.start) / (CFG.impact.full - CFG.impact.start));
      if (hit > 0) {
        const k = 0.4 + 0.6 * hit;
        this.kick({ strong: CFG.impact.strong * k, weak: CFG.impact.weak * hit, lt: 0.6 * hit, rt: 0.6 * hit }, CFG.impact.tau * (0.6 + hit), now);
      }
    }
    this.prevVel = [...s.vel];

    // ---- Schakelen: tik (koppeling die grijpt), niet bij stilstand in/uit z'n vrij ----
    if (this.prevGear !== null && s.gear !== this.prevGear && speed > 1) {
      const up = s.gear > this.prevGear;
      const c = up ? CFG.shift.up : CFG.shift.down;
      const load = up ? 0.6 + 0.4 * s.throttle : 1;
      this.kick({ strong: c.strong * load, weak: c.weak * load, lt: 0, rt: up ? 0.15 * load : 0 }, c.tau, now);
    }
    this.prevGear = s.gear;

    // ---- Doorlopend ----
    const mix: Mix = { strong: 0, weak: 0, lt: 0, rt: 0 };
    const add = (m: Partial<Mix>, k = 1) => {
      mix.strong = Math.max(mix.strong, (m.strong ?? 0) * k);
      mix.weak = Math.max(mix.weak, (m.weak ?? 0) * k);
      mix.lt = Math.max(mix.lt, (m.lt ?? 0) * k);
      mix.rt = Math.max(mix.rt, (m.rt ?? 0) * k);
    };

    // Wegdek / curbs: alleen bij snelheid, zacht ingezet (kwadraat) zodat glad asfalt stil blijft.
    const road = this.road * this.road * speedK;
    add({ strong: CFG.road.strong, weak: CFG.road.weak }, road);

    // Banden over de grens: voor = onderstuur (schuren), achter = overstuur (grommen).
    if (speed > 5) {
      let front = 0, rear = 0, lock = 0, spin = 0;
      s.wheels.forEach((w, i) => {
        if (!w.contact) return;
        const isRear = i >= 2;
        const peak = isRear ? TIRES.rearLatPeakAngle : TIRES.latPeakAngle;
        const deg = (Math.abs(w.latSlip) * 180) / Math.PI;
        const over = clamp01((deg - peak) / (peak * 1.5));
        if (isRear) rear = Math.max(rear, over);
        else front = Math.max(front, over);
        if (w.longSlip < -0.3) lock = Math.max(lock, clamp01((-w.longSlip - 0.3) / 0.5));
        if (isRear && w.longSlip > 0.2) spin = Math.max(spin, clamp01((w.longSlip - 0.2) / 0.6));
      });
      const sk = 0.4 + 0.6 * speedK;
      add(CFG.understeer, front * sk);
      add(CFG.oversteer, rear * sk);
      // Blokkeren: ratelen (niet als ABS ingrijpt, dat heeft zijn eigen ritme)
      if (!aids.absActive && lock > 0) add({ strong: CFG.lock.strong, weak: CFG.lock.weak * wobble(now, 30), lt: CFG.lock.trigger }, lock);
      if (!aids.tcActive && spin > 0) add({ weak: CFG.spin.weak, rt: CFG.spin.trigger }, spin);
    }

    if (aids.handbrake > 0.1 && speed > CFG.handbrake.minSpeed) add(CFG.handbrake, aids.handbrake);

    // Ritmisch: ABS (rempedaal pulseert), TC (gas wordt onderbroken), begrenzer.
    if (aids.absActive) {
      const on = square(now, CFG.abs.hz) * (0.5 + 0.5 * aids.brake);
      add({ weak: CFG.abs.weak, strong: CFG.abs.weak * 0.25, lt: CFG.abs.trigger }, on);
    }
    if (aids.tcActive) add({ weak: CFG.tc.weak, rt: CFG.tc.trigger }, square(now, CFG.tc.hz));
    if (s.rpm > ENGINE.maxRPM * 0.985 && s.throttle > 0.5) add({ weak: CFG.limiter.weak }, square(now, CFG.limiter.hz));

    // Korte effecten (bonk, klap, schakelen) sterven exponentieel uit.
    this.transients = this.transients.filter((t) => {
      const k = Math.exp(-(now - t.t0) / t.tau);
      if (k < 0.03) return false;
      add(t, k);
      return true;
    });

    // ---- Omhullende: snel aan, zacht uit (geen harde randen, geen ruis van frame tot frame) ----
    const up = 1 - Math.exp(-dt / CFG.attack);
    const down = 1 - Math.exp(-dt / CFG.release);
    for (const key of ['strong', 'weak', 'lt', 'rt'] as const) {
      const cur = this.env[key];
      const target = mix[key];
      // Ritmische effecten mogen hard uit (anders smeert het ABS-tikken uit tot een brom).
      const rhythmic = (key === 'lt' || key === 'weak') && (aids.absActive || aids.tcActive);
      this.env[key] = target > cur ? cur + (target - cur) * up : rhythmic ? target : cur + (target - cur) * down;
      if (this.env[key] < 0.005) this.env[key] = 0;
    }

    const actuator = connectedPad()?.vibrationActuator as Actuator | undefined;
    if (actuator) return this.sendPad(actuator, now);
    if (this.phone) this.sendPhone(now, aids);
  }

  private sendPad(actuator: Actuator, now: number) {
    const m = this.strength;
    // Perceptie: kleine waarden iets ophalen (motortjes doen onder ~5% niets), dan schalen.
    const shape = (v: number) => (v <= 0 ? 0 : Math.min(1, (0.04 + 0.96 * Math.pow(v, 0.85)) * m));
    const out: Mix = { strong: shape(this.env.strong), weak: shape(this.env.weak), lt: shape(this.env.lt), rt: shape(this.env.rt) };
    const silent = out.strong + out.weak + out.lt + out.rt === 0;
    if (silent) {
      if (this.active && now - this.lastSend > CFG.effectMs) this.active = false; // laatste effect is afgelopen
      if (this.sent.strong + this.sent.weak + this.sent.lt + this.sent.rt > 0) {
        this.sent = { ...ZERO };
        void actuator.reset?.().catch(() => {}); // direct stil, niet het effect laten uitlopen
      }
      return;
    }
    const changed = (['strong', 'weak', 'lt', 'rt'] as const).some((k) => Math.abs(out[k] - this.sent[k]) > 0.02);
    const since = now - this.lastSend;
    if (since < CFG.sendMs || (!changed && since < CFG.keepAliveMs)) return;
    this.lastSend = now;
    this.sent = out;
    this.active = true;
    const triggers = actuator.effects?.includes('trigger-rumble');
    const params = { startDelay: 0, duration: CFG.effectMs, strongMagnitude: out.strong, weakMagnitude: out.weak };
    // Zonder triggermotortjes: wat op de triggers zou komen naar de lichte motor.
    if (triggers) {
      void actuator.playEffect('trigger-rumble' as GamepadHapticEffectType, { ...params, leftTrigger: out.lt, rightTrigger: out.rt }).catch(() => {});
    } else {
      params.weakMagnitude = Math.min(1, Math.max(out.weak, 0.6 * Math.max(out.lt, out.rt)));
      void actuator.playEffect('dual-rumble', params).catch(() => {});
    }
  }

  /** Telefoon: alleen aan/uit, dus korte tikken voor gebeurtenissen en ABS. */
  private sendPhone(now: number, aids: HapticsInput) {
    const peak = Math.max(this.env.strong, this.env.weak, this.env.lt) * this.strength;
    const gap = aids.absActive ? 80 : 110;
    if (peak > 0.18 && now - this.lastPhone > gap) {
      this.lastPhone = now;
      this.active = true;
      navigator.vibrate(Math.round(8 + 30 * Math.min(1, peak)));
    }
  }

  /** Kort effect bovenop de rest; sterft uit met tijdconstante `tau` (ms). */
  private kick(m: Mix, tau: number, now: number) {
    // Hetzelfde soort effect dat nog loopt en sterker is: niet stapelen.
    const live = this.transients.find((t) => t.tau === tau);
    if (live && live.strong * Math.exp(-(now - live.t0) / live.tau) >= m.strong) return;
    if (live) this.transients.splice(this.transients.indexOf(live), 1);
    this.transients.push({ ...m, t0: now, tau });
    this.lastSend = 0; // direct versturen
    this.lastPhone = 0;
  }

  /** Alles stil (pauze, uitgezet). */
  stop() {
    this.prevVel = null;
    this.prevSusp = [];
    this.prevGear = null;
    this.transients = [];
    this.road = 0;
    this.env = { ...ZERO };
    this.sent = { ...ZERO };
    if (!this.active) return;
    this.active = false;
    void connectedPad()?.vibrationActuator?.reset().catch(() => {});
    if (this.phone) navigator.vibrate(0);
  }
}

function loadStrength() {
  const v = Number(localStorage.getItem(STORE_KEY));
  return localStorage.getItem(STORE_KEY) !== null && Number.isFinite(v) ? clamp01(v) : 0.75;
}

function connectedPad(): Gamepad | null {
  for (const p of navigator.getGamepads?.() ?? []) if (p?.connected) return p;
  return null;
}

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
/** Blokgolf 0/1 met frequentie `hz` (helft aan). */
const square = (now: number, hz: number) => ((now * hz) / 1000) % 1 < 0.5 ? 1 : 0;
/** Lichte schommeling 0,5..1 (ratelen). */
const wobble = (now: number, hz: number) => 0.75 + 0.25 * Math.sin((now * hz * Math.PI * 2) / 1000);
