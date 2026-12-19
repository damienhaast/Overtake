import type { InputManager } from '../input/input';

/**
 * Schermknoppen voor telefoon en tablet (liggend):
 *  - linksonder: sturen ◀ ▶ (één vlak: je kunt van links naar rechts schuiven zonder los te laten)
 *  - rechtsonder: REM en GAS, met daarboven − / + (schakelen) en DRS
 *  - linksboven: camera, reset en automaat/handmatig
 * Elke knop zet dezelfde toetscode als het toetsenbord (InputManager.setTouch), dus sturen, gas en
 * remmen lopen via dezelfde afvlakking als de toetsen. Meerdere vingers tegelijk werken (pointer events).
 *
 * Zichtbaar op een touchscreen (of na de eerste aanraking); verdwijnt als je een toetsenbord of
 * controller gebruikt. Zet ook `touch-on` op <html>, waarmee HUD, rondetijden en FPS-teller plaats maken.
 */
const CSS = `
.tc { position: fixed; inset: 0; z-index: 4; pointer-events: none; user-select: none; -webkit-user-select: none;
  --s: clamp(62px, 21vh, 92px); --gap: clamp(8px, 2.5vh, 14px);
  --pad-l: max(18px, env(safe-area-inset-left)); --pad-r: max(18px, env(safe-area-inset-right)); --pad-b: max(16px, env(safe-area-inset-bottom)); }
.tc[hidden] { display: none; }
.tc button { pointer-events: auto; touch-action: none; -webkit-tap-highlight-color: transparent; -webkit-touch-callout: none;
  margin: 0; padding: 0; border: 2px solid #ffffff38; background: #00000070; color: #fff; font: 800 13px/1 system-ui, sans-serif;
  letter-spacing: 0.06em; backdrop-filter: blur(6px); -webkit-backdrop-filter: blur(6px); transition: background 0.06s, transform 0.06s; }
.tc button.down { background: #ffffffd9; color: #111; border-color: #fff; transform: scale(0.96); }
.tc__steer { position: absolute; left: var(--pad-l); bottom: var(--pad-b); display: flex; gap: var(--gap); pointer-events: auto; touch-action: none; }
.tc__steer button { width: calc(var(--s) * 1.12); height: calc(var(--s) * 1.12); border-radius: 50%; font-size: calc(var(--s) * 0.34); pointer-events: none; }
.tc__right { position: absolute; right: var(--pad-r); bottom: var(--pad-b); display: flex; flex-direction: column; align-items: flex-end; gap: var(--gap); }
.tc__small { display: flex; gap: var(--gap); }
.tc__small button { width: calc(var(--s) * 0.62); height: calc(var(--s) * 0.5); border-radius: 10px; font-size: 15px; }
.tc__small button.on { background: #3ddc84; color: #111; border-color: #3ddc84; }
.tc__pedals { display: flex; align-items: flex-end; gap: var(--gap); }
.tc__brake { width: calc(var(--s) * 0.95); height: calc(var(--s) * 1.05); border-radius: 16px; }
.tc__gas { width: calc(var(--s) * 0.95); height: calc(var(--s) * 1.45); border-radius: 16px; }
.tc__brake.down { background: #ff3b30; border-color: #ff3b30; color: #fff; }
.tc__gas.down { background: #3ddc84; border-color: #3ddc84; }
.tc__top { position: absolute; top: max(16px, env(safe-area-inset-top)); left: max(16px, env(safe-area-inset-left)); display: flex; gap: 10px; }
.tc__top button { min-width: 44px; height: 40px; padding: 0 10px; border-radius: 12px; border: 0; background: #000000a0; font-size: 11px; }
.tc__rotate { position: absolute; left: 50%; top: 40%; transform: translate(-50%, -50%); display: none; padding: 12px 16px; border-radius: 10px;
  background: #000000c0; color: #fff; font: 600 14px/1.3 system-ui, sans-serif; text-align: center; }
@media (orientation: portrait) { .tc__rotate { display: block; } }

/* Andere UI maakt plaats voor de knoppen. */
.touch-on .hud { right: 50%; transform: translateX(50%); bottom: max(10px, env(safe-area-inset-bottom)); min-width: 0; padding: 8px 12px; }
.touch-on .hud__title { display: none; }
.touch-on .hud__gear, .touch-on .hud__speed { font-size: 30px; }
.touch-on .hud__rpm { margin-top: 6px; font-size: 11px; }
.touch-on .hud__aids { margin-top: 6px; gap: 4px; }
.touch-on .hud__aid { font-size: 10px; padding: 2px 5px; }
/* Rondetijden compact onder de knoppen linksboven: tijd, drie sectorbalkjes en je beste ronde. */
.touch-on .laps { top: calc(max(10px, env(safe-area-inset-top)) + 50px); left: max(10px, env(safe-area-inset-left)); width: 176px; padding: 7px 10px; }
.touch-on .laps__head { height: 18px; }
.touch-on .laps__label { font-size: 9px; }
.touch-on .laps__delta { font-size: 10px; padding: 2px 5px; }
.touch-on .laps__now { font-size: 22px; }
.touch-on .laps__sectors { margin-top: 5px; gap: 3px; }
.touch-on .laps__sector { grid-template-columns: 16px 1fr 46px; gap: 6px; font-size: 11px; }
.touch-on .laps__sector b { font-size: 9px; }
.touch-on .laps__diff { display: none; }
.touch-on .laps__foot { margin-top: 6px; padding-top: 5px; grid-template-columns: 1fr 1fr; }
.touch-on .laps__item:last-child { display: none; }
@media (max-height: 380px) { .touch-on .laps__foot { display: none; } }
/* Sessiebalk middenboven tussen de knoppen; de lobbychip (staat ook in ⌂) maakt plaats. */
.touch-on .sbar { top: max(14px, env(safe-area-inset-top)); }
.touch-on .stand { top: calc(max(10px, env(safe-area-inset-top)) + 50px); right: max(10px, env(safe-area-inset-right)); }
@media (max-width: 1100px) { html:has(.sbar:not([hidden])) .home-chip { display: none; } }
.touch-on .fps-counter { top: auto; bottom: calc(max(10px, env(safe-area-inset-bottom)) + 96px); left: 50%; transform: translateX(-50%);
  font-size: 10px; white-space: nowrap; }
.touch-on .fps-counter__res { display: none; }
@media (max-height: 420px) { .touch-on .hud__rpm, .touch-on .hud__bar { display: none; } .touch-on .fps-counter { bottom: calc(max(10px, env(safe-area-inset-bottom)) + 70px); } }
html.touch-on, html.touch-on body { overscroll-behavior: none; -webkit-user-select: none; user-select: none; -webkit-touch-callout: none; }
`;

type Btn = { el: HTMLButtonElement; code: string };

export class TouchControls {
  private readonly style: HTMLStyleElement;
  private readonly root: HTMLDivElement;
  private readonly top: HTMLDivElement;
  private readonly drs: HTMLButtonElement;
  private readonly box: HTMLButtonElement;
  private readonly steerLeft: HTMLButtonElement;
  private readonly steerRight: HTMLButtonElement;
  /** Vingers op het stuurvlak: pointerId → kant. */
  private readonly steerPointers = new Map<number, 'KeyA' | 'KeyD'>();
  private readonly held: Btn[] = [];
  private readonly listeners = new AbortController();
  private shown = false;

  constructor(parent: HTMLElement, private readonly input: InputManager, canVibrate: () => boolean = () => true) {
    const { signal } = this.listeners;
    this.style = document.createElement('style');
    this.style.textContent = CSS;
    document.head.appendChild(this.style);

    this.root = document.createElement('div');
    this.root.className = 'tc';
    this.root.hidden = true;
    this.root.innerHTML = `
      <div class="tc__steer" aria-label="Sturen"><button type="button" aria-label="Links">◀</button><button type="button" aria-label="Rechts">▶</button></div>
      <div class="tc__right">
        <div class="tc__small">
          <button type="button" data-code="KeyQ" aria-label="Terugschakelen">−</button>
          <button type="button" data-code="KeyE" aria-label="Opschakelen">+</button>
          <button type="button" data-code="KeyX" class="tc__drs" style="font-size:11px">DRS</button>
        </div>
        <div class="tc__pedals">
          <button type="button" data-code="KeyS" class="tc__brake">REM</button>
          <button type="button" data-code="KeyW" class="tc__gas">GAS</button>
        </div>
      </div>
      <div class="tc__rotate">Draai je telefoon een kwartslag<br>voor de beste weergave</div>`;
    this.top = document.createElement('div');
    this.top.className = 'tc__top';
    this.top.innerHTML = `
      <button type="button" data-code="KeyR" aria-label="Auto resetten">RESET</button>
      <button type="button" data-code="KeyG" class="tc__box" aria-label="Automaat of handmatig">AUTO</button>`;
    this.root.appendChild(this.top);
    parent.appendChild(this.root);

    const q = <T extends HTMLElement>(sel: string) => this.root.querySelector<T>(sel)!;
    this.drs = q('.tc__drs');
    this.box = q('.tc__box');
    const steer = q<HTMLDivElement>('.tc__steer');
    [this.steerLeft, this.steerRight] = Array.from(steer.querySelectorAll('button'));

    // ---- Knoppen die je vasthoudt (gas, rem) of aantikt (de rest): allemaal hetzelfde ----
    for (const el of this.root.querySelectorAll<HTMLButtonElement>('button[data-code]')) {
      const b: Btn = { el, code: el.dataset.code! };
      this.held.push(b);
      el.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        capture(el, e.pointerId);
        el.classList.add('down');
        input.setTouch(b.code, true);
        if (canVibrate()) tick(6);
      }, { signal });
      const up = () => {
        el.classList.remove('down');
        input.setTouch(b.code, false);
      };
      el.addEventListener('pointerup', up, { signal });
      el.addEventListener('pointercancel', up, { signal });
      el.addEventListener('lostpointercapture', up, { signal });
      el.addEventListener('contextmenu', (e) => e.preventDefault(), { signal });
    }

    // ---- Stuurvlak: links/rechts volgt de vinger, ook als je doorschuift ----
    const sideOf = (x: number) => {
      const r = steer.getBoundingClientRect();
      return x < r.left + r.width / 2 ? 'KeyA' : 'KeyD';
    };
    steer.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      capture(steer, e.pointerId);
      this.steerPointers.set(e.pointerId, sideOf(e.clientX));
      this.syncSteer();
    }, { signal });
    steer.addEventListener('pointermove', (e) => {
      if (!this.steerPointers.has(e.pointerId)) return;
      const side = sideOf(e.clientX);
      if (side === this.steerPointers.get(e.pointerId)) return;
      this.steerPointers.set(e.pointerId, side);
      this.syncSteer();
    }, { signal });
    const release = (e: PointerEvent) => {
      if (!this.steerPointers.delete(e.pointerId)) return;
      this.syncSteer();
    };
    steer.addEventListener('pointerup', release, { signal });
    steer.addEventListener('pointercancel', release, { signal });
    steer.addEventListener('lostpointercapture', release, { signal });
    steer.addEventListener('contextmenu', (e) => e.preventDefault(), { signal });

    // ---- Wanneer tonen ----
    if (matchMedia('(pointer: coarse)').matches) this.show(true);
    window.addEventListener('pointerdown', (e) => e.pointerType === 'touch' && this.show(true), { signal, capture: true });
    window.addEventListener('keydown', () => this.show(false), { signal });
    document.addEventListener('visibilitychange', () => document.hidden && this.releaseAll(), { signal });
  }

  /** Eén keer per frame: verbergen zodra een controller gebruikt wordt; DRS- en AUTO-knop bijwerken. */
  update(device: InputManager['device'], drsOpen: boolean, automatic: boolean) {
    if (device === 'gamepad' && this.shown) this.show(false);
    if (!this.shown) return;
    this.drs.classList.toggle('on', drsOpen);
    const label = automatic ? 'AUTO' : 'MAN';
    if (this.box.textContent !== label) this.box.textContent = label;
  }

  /** Alle knoppen los (menu open, app naar de achtergrond). */
  releaseAll() {
    this.steerPointers.clear();
    this.syncSteer();
    for (const b of this.held) b.el.classList.remove('down');
    this.input.releaseTouch();
  }

  dispose() {
    this.listeners.abort();
    this.releaseAll();
    this.root.remove();
    this.style.remove();
    document.documentElement.classList.remove('touch-on');
  }

  private show(v: boolean) {
    if (v === this.shown) return;
    this.shown = v;
    this.root.hidden = !v;
    document.documentElement.classList.toggle('touch-on', v);
    if (!v) this.releaseAll();
  }

  private syncSteer() {
    const sides = new Set(this.steerPointers.values());
    for (const [el, code] of [[this.steerLeft, 'KeyA'], [this.steerRight, 'KeyD']] as const) {
      const on = sides.has(code);
      el.classList.toggle('down', on);
      this.input.setTouch(code, on);
    }
  }
}

/** Heel kort tikje bij het indrukken (Android; iPhone-Safari kent geen trillen). */
function tick(ms: number) {
  if (typeof navigator.vibrate === 'function') navigator.vibrate(ms);
}

/** Vinger aan de knop vastmaken (ook als hij eraf schuift); faalt stil als de pointer al weg is. */
function capture(el: Element, id: number) {
  try {
    el.setPointerCapture(id);
  } catch {
    /* pointer bestaat niet (meer) */
  }
}
