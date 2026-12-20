/** Genormaliseerde speler-input, los van het apparaat. */
export interface DriverInput {
  steer: number; // -1 (links) .. 1 (rechts)
  throttle: number; // 0..1
  brake: number; // 0..1
  handbrake: number; // 0..1
}

/**
 * Alle bediening op één plek (ook voor het overzicht in het menu). `pad` koppelt controllerknoppen
 * (standard mapping) aan de toetscode waar de game-loop op reageert.
 */
export interface Control {
  label: string;
  keys: string;
  pad: string;
  bind?: [button: number, code: string][];
}
export const CONTROLS: Control[] = [
  { label: 'Gas / remmen', keys: 'W / S  of  ↑ / ↓', pad: 'RT / LT' },
  { label: 'Sturen', keys: 'A / D  of  ← / →', pad: 'Linker stick' },
  { label: 'Handrem', keys: 'Spatie', pad: 'B / rondje' },
  { label: 'Opschakelen / terugschakelen', keys: 'E / Q', pad: 'RB / LB', bind: [[5, 'KeyE'], [4, 'KeyQ']] },
  { label: 'Automaat ↔ handmatig', keys: 'G', pad: 'D-pad omhoog', bind: [[12, 'KeyG']] },
  { label: 'DRS', keys: 'X', pad: 'A / kruisje', bind: [[0, 'KeyX']] },
  { label: 'ABS aan/uit', keys: 'B', pad: 'D-pad links', bind: [[14, 'KeyB']] },
  { label: 'Tractiecontrole aan/uit', keys: 'T', pad: 'D-pad rechts', bind: [[15, 'KeyT']] },
  { label: 'Auto resetten', keys: 'R', pad: 'Y / driehoek', bind: [[3, 'KeyR']] },
  { label: 'Achteruitkijken', keys: 'C', pad: 'R3 (stick indrukken)' },
  { label: 'Om de auto heen kijken', keys: 'Rechtermuisknop slepen', pad: 'Rechter stick' },
  { label: 'Vrije camera (spel staat stil)', keys: 'P · vliegen: WASD, E/Q, Shift · kijken: muis slepen · wiel: snelheid', pad: '–' },
  { label: 'Geluid aan/uit', keys: 'M', pad: 'D-pad omlaag', bind: [[13, 'KeyM']] },
  { label: 'Ideale lijn: overal → bochten → uit', keys: 'L', pad: '–' },
  { label: 'Ghost car (beste ronde) aan/uit', keys: 'H', pad: '–' },
  { label: 'FPS-teller', keys: 'F', pad: 'View / Share', bind: [[8, 'KeyF']] },
  { label: 'Dit menu', keys: 'Esc', pad: 'Start / Options' },
  { label: 'Circuit wisselen', keys: '1 / 2', pad: '–' },
];

/** Bediening op een touchscreen (voor het overzicht in het menu; zie ui/touchControls.ts). */
export const TOUCH_CONTROLS: [label: string, how: string][] = [
  ['Sturen', 'Pijlknoppen linksonder'],
  ['Gas / remmen', 'GAS / REM rechtsonder'],
  ['Achteruit', 'REM vasthouden als je stilstaat'],
  ['Schakelen', 'Altijd automatisch'],
  ['DRS', 'Boven gas en rem'],
  ['Reset', 'Knop rechtsboven'],
];

const GAMEPAD_DEADZONE = 0.12;
const TRIGGER_DEADZONE = 0.04;
const LOOK_DEADZONE = 0.18;
/** Toetsen die de pagina anders laten scrollen. */
const SCROLL_KEYS = new Set(['Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight']);

/** Snelheden voor het smoothen van digitale (toetsenbord) input, in eenheden per seconde. */
const KB = {
  steerRate: 4.5, // midden → vol in ~0,22 s
  steerReturnRate: 14, // loslaten → midden in ~0,07 s
  throttleRate: 3.5,
  throttleReleaseRate: 6,
  brakeRate: 3, // ~0,33 s tot vol remmen: remdruk bouwt op, niet in één klap
  brakeReleaseRate: 8,
};

function deadzone(v: number, dz: number) {
  const a = Math.abs(v);
  if (a < dz) return 0;
  return (Math.sign(v) * (a - dz)) / (1 - dz);
}

function approach(cur: number, target: number, rateUp: number, rateDown: number, dt: number) {
  const rising = Math.abs(target) > Math.abs(cur) && Math.sign(target) === Math.sign(cur || target);
  const rate = rising ? rateUp : rateDown;
  const d = target - cur;
  const step = rate * dt;
  return Math.abs(d) <= step ? target : cur + Math.sign(d) * step;
}

/** Eerste aangesloten controller met de standaardindeling. */
export function connectedPad(): Gamepad | null {
  for (const p of navigator.getGamepads?.() ?? []) if (p?.connected && p.mapping === 'standard') return p;
  return null;
}

export class InputManager {
  readonly state: DriverInput = { steer: 0, throttle: 0, brake: 0, handbrake: 0 };
  /** Laatst actieve apparaat (toetsenbord, controller of touch). */
  device: 'keyboard' | 'gamepad' | 'touch' = 'keyboard';

  /** Rondkijken: rechter joystick (x: -1 links..1 rechts, y: -1 omhoog..1 omlaag) en achteruitkijken. */
  readonly look = { x: 0, y: 0, back: false };

  private keys = new Set<string>();
  /** Ingedrukte schermknoppen (touch), zelfde codes als het toetsenbord. */
  private touch = new Set<string>();
  private pressedOnce = new Set<string>();
  private kb: DriverInput = { steer: 0, throttle: 0, brake: 0, handbrake: 0 };
  private gamepadButtonsPrev: boolean[] = [];
  private menuButtonPrev = false;
  private readonly listeners = new AbortController();

  constructor(target: Window = window) {
    const { signal } = this.listeners;
    target.addEventListener(
      'keydown',
      (e) => {
        if (!e.repeat) this.pressedOnce.add(e.code);
        this.keys.add(e.code);
        // Niet in invoervelden (schuifregelaars met pijltjes, knoppen met spatie).
        const field = e.target instanceof HTMLElement && e.target.closest('input, select, button, textarea');
        if (SCROLL_KEYS.has(e.code) && !field) e.preventDefault();
      },
      { signal },
    );
    target.addEventListener('keyup', (e) => this.keys.delete(e.code), { signal });
    target.addEventListener('blur', () => this.keys.clear(), { signal });
  }

  dispose() {
    this.listeners.abort();
  }

  /** Schermknop (touch) ingedrukt of losgelaten; werkt als de toets met dezelfde code. */
  setTouch(code: string, down: boolean) {
    if (down && !this.touch.has(code)) this.pressedOnce.add(code);
    if (down) this.touch.add(code);
    else this.touch.delete(code);
  }

  /** Alle schermknoppen los (bv. als het menu opengaat of de app naar de achtergrond gaat). */
  releaseTouch() {
    this.touch.clear();
  }

  /** Alle losse toetsdrukken vergeten (bv. tijdens een pauze). */
  clearPresses() {
    this.pressedOnce.clear();
  }

  /** Wordt de toets nu ingedrukt gehouden? */
  isDown(code: string) {
    return this.keys.has(code);
  }

  /** True als de toets sinds de vorige consume() is ingedrukt. */
  consumePress(code: string) {
    const had = this.pressedOnce.has(code);
    this.pressedOnce.delete(code);
    return had;
  }

  /** Schakelverzoek sinds de vorige aanroep: +1 = op (E / RB), -1 = terug (Q / LB), 0 = geen. */
  consumeShift(): 1 | -1 | 0 {
    const up = this.consumePress('KeyE');
    const down = this.consumePress('KeyQ');
    return up === down ? 0 : up ? 1 : -1;
  }

  /** Start / Options op de controller ingedrukt (ook als het spel gepauzeerd is)? */
  pollMenuButton() {
    const down = !!connectedPad()?.buttons[9]?.pressed;
    const pressed = down && !this.menuButtonPrev;
    this.menuButtonPrev = down;
    return pressed;
  }

  /** Eén keer per frame aanroepen. */
  update(dt: number) {
    const k = this.keys;
    const t = this.touch;
    const left = k.has('KeyA') || k.has('ArrowLeft') || t.has('KeyA');
    const right = k.has('KeyD') || k.has('ArrowRight') || t.has('KeyD');
    const up = k.has('KeyW') || k.has('ArrowUp') || t.has('KeyW');
    const down = k.has('KeyS') || k.has('ArrowDown') || t.has('KeyS');
    const hb = k.has('Space') || t.has('Space');

    const steerTarget = (right ? 1 : 0) - (left ? 1 : 0);
    // Tegensturen gaat via 0 en gebruikt dan de snelle terugkeer-rate
    this.kb.steer = approach(this.kb.steer, steerTarget, KB.steerRate, KB.steerReturnRate, dt);
    this.kb.throttle = approach(this.kb.throttle, up ? 1 : 0, KB.throttleRate, KB.throttleReleaseRate, dt);
    this.kb.brake = approach(this.kb.brake, down ? 1 : 0, KB.brakeRate, KB.brakeReleaseRate, dt);
    this.kb.handbrake = hb ? 1 : 0;

    this.look.x = 0;
    this.look.y = 0;
    this.look.back = k.has('KeyC');
    const pad = this.readGamepad();
    const kbActive = left || right || up || down || hb;
    if (pad && !kbActive && (pad.active || this.device === 'gamepad')) {
      this.device = 'gamepad';
      Object.assign(this.state, pad.input);
      // toetsenbordstate laten uitlopen zodat wisselen soepel blijft
    } else {
      if (kbActive) this.device = t.size > 0 ? 'touch' : 'keyboard';
      Object.assign(this.state, this.kb);
    }
  }

  private readGamepad(): { input: DriverInput; active: boolean } | null {
    const gp = connectedPad();
    if (!gp) return null;
    const steer = deadzone(gp.axes[0] ?? 0, GAMEPAD_DEADZONE);
    // Standard mapping: button 7 = RT (gas), 6 = LT (rem), 1 = B / rondje (handrem)
    const rt = deadzone(gp.buttons[7]?.value ?? 0, TRIGGER_DEADZONE);
    const lt = deadzone(gp.buttons[6]?.value ?? 0, TRIGGER_DEADZONE);
    const hb = gp.buttons[1]?.pressed ? 1 : 0;
    // Knoppen sturen dezelfde codes als het toetsenbord (zie CONTROLS); Start (9) zit in pollMenuButton().
    const btns = gp.buttons.map((b) => b.pressed);
    const edge = (i: number, code: string) => btns[i] && !this.gamepadButtonsPrev[i] && this.pressedOnce.add(code);
    for (const c of CONTROLS) for (const [button, code] of c.bind ?? []) edge(button, code);
    this.gamepadButtonsPrev = btns;

    // Rechter joystick (axes 2/3) met radiale deadzone; R3 (11) = achteruitkijken
    const lx = gp.axes[2] ?? 0, ly = gp.axes[3] ?? 0;
    const mag = Math.hypot(lx, ly);
    if (mag > LOOK_DEADZONE) {
      const scaled = Math.min(1, (mag - LOOK_DEADZONE) / (1 - LOOK_DEADZONE)) / mag;
      this.look.x = lx * scaled;
      this.look.y = ly * scaled;
    }
    if (btns[11]) this.look.back = true;

    const active = Math.abs(steer) > 0 || rt > 0 || lt > 0 || hb > 0;
    return { input: { steer, throttle: rt, brake: lt, handbrake: hb }, active };
  }
}
