/**
 * Minimale HUD rechtsonder: versnelling, snelheid (km/u), toerental met een balk naar de begrenzer,
 * ABS/TC (gedimd = uit, wit = aan, oranje = grijpt nu in), DRS (groen = open) en AUTO/MAN (versnellingsbak).
 * De DOM wordt alleen aangepast als een getoonde waarde echt verandert.
 */
const CSS = `
.hud { position: fixed; right: 24px; bottom: 24px; z-index: 5; min-width: 200px; padding: 12px 16px;
  border-radius: 10px; background: #000000a0; color: #fff; font: 500 13px/1.2 system-ui, sans-serif;
  font-variant-numeric: tabular-nums; pointer-events: none; user-select: none; }
.hud__top { display: flex; align-items: flex-end; gap: 16px; }
.hud__gear { font-size: 44px; font-weight: 700; line-height: 1; min-width: 28px; text-align: center; }
.hud__speed { font-size: 44px; font-weight: 700; line-height: 1; }
.hud__unit { margin-left: 6px; font-size: 13px; opacity: 0.7; }
.hud__rpm { margin-top: 10px; display: flex; justify-content: space-between; opacity: 0.85; }
.hud__bar { margin-top: 6px; height: 6px; border-radius: 3px; background: #ffffff26; overflow: hidden; }
.hud__fill { height: 100%; width: 100%; background: #fff; transform-origin: left; }
.hud__fill.redline { background: #ff3b30; }
.hud__title { margin-bottom: 8px; font-size: 11px; opacity: 0.65; }
.hud__aids { margin-top: 10px; display: flex; gap: 6px; }
.hud__aid { padding: 2px 7px; border-radius: 4px; font-size: 11px; font-weight: 700; letter-spacing: 0.05em;
  border: 1px solid #ffffff33; color: #ffffff4d; }
.hud__aid.on { color: #fff; border-color: #ffffffb3; }
.hud__aid.drs-open { color: #111; background: #3ddc84; border-color: #3ddc84; }
.hud__aid.active { color: #111; background: #ffb020; border-color: #ffb020; }
`;

export interface HudState {
  speedKmh: number;
  rpm: number;
  /** -1 = achteruit, 0 = neutraal, 1..n */
  gear: number;
  abs: boolean;
  absActive: boolean;
  tc: boolean;
  tcActive: boolean;
  drs: boolean;
  /** Automaat (AUTO) of handmatig schakelen (MAN). */
  automatic: boolean;
}

export class Hud {
  private readonly root: HTMLDivElement;
  private readonly style: HTMLStyleElement;
  private readonly gear: HTMLSpanElement;
  private readonly speed: HTMLSpanElement;
  private readonly rpm: HTMLSpanElement;
  private readonly fill: HTMLDivElement;
  private readonly abs: HTMLSpanElement;
  private readonly tc: HTMLSpanElement;
  private readonly drs: HTMLSpanElement;
  private readonly box: HTMLSpanElement;
  private last: Record<string, string | number> = {};

  constructor(parent: HTMLElement, private readonly maxRPM: number, title = '') {
    this.style = document.createElement('style');
    this.style.textContent = CSS;
    document.head.appendChild(this.style);

    this.root = document.createElement('div');
    this.root.className = 'hud';
    this.root.innerHTML = `
      <div class="hud__title"></div>
      <div class="hud__top">
        <span class="hud__gear">N</span>
        <div><span class="hud__speed">0</span><span class="hud__unit">km/u</span></div>
      </div>
      <div class="hud__rpm"><span>TPM</span><span class="hud__rpmval">0</span></div>
      <div class="hud__bar"><div class="hud__fill"></div></div>
      <div class="hud__aids"><span class="hud__aid hud__abs">ABS</span><span class="hud__aid hud__tc">TC</span><span class="hud__aid hud__drs">DRS</span><span class="hud__aid on hud__box">AUTO</span></div>`;
    parent.appendChild(this.root);
    const q = <T extends HTMLElement>(sel: string) => this.root.querySelector<T>(sel)!;
    q('.hud__title').textContent = title;
    this.gear = q('.hud__gear');
    this.speed = q('.hud__speed');
    this.rpm = q('.hud__rpmval');
    this.fill = q('.hud__fill');
    this.abs = q('.hud__abs');
    this.tc = q('.hud__tc');
    this.drs = q('.hud__drs');
    this.box = q('.hud__box');
  }

  /** Eén keer per frame. */
  update(s: HudState) {
    this.set('gear', s.gear === -1 ? 'R' : s.gear === 0 ? 'N' : String(s.gear), (v) => (this.gear.textContent = v));
    this.set('speed', Math.round(Math.abs(s.speedKmh)), (v) => (this.speed.textContent = String(v)));
    // op 50 tpm afronden: niet laten flikkeren op de laatste cijfers
    this.set('rpm', Math.round(s.rpm / 50) * 50, (v) => (this.rpm.textContent = v.toLocaleString('nl-NL')));
    this.set('fill', Math.round(Math.min(1, s.rpm / this.maxRPM) * 200) / 200, (v) => {
      this.fill.style.transform = `scaleX(${v})`;
      this.fill.classList.toggle('redline', v > 0.93);
    });
    this.set('abs', aidState(s.abs, s.absActive), (v) => (this.abs.className = `hud__aid hud__abs ${v}`));
    this.set('tc', aidState(s.tc, s.tcActive), (v) => (this.tc.className = `hud__aid hud__tc ${v}`));
    this.set('drs', s.drs ? 'drs-open' : '', (v) => (this.drs.className = `hud__aid hud__drs ${v}`));
    this.set('box', s.automatic ? 'AUTO' : 'MAN', (v) => (this.box.textContent = v));
  }

  private set<T extends string | number>(key: string, value: T, apply: (v: T) => void) {
    if (this.last[key] === value) return;
    this.last[key] = value;
    apply(value);
  }

  dispose() {
    this.root.remove();
    this.style.remove();
  }
}

const aidState = (on: boolean, active: boolean) => (!on ? '' : active ? 'on active' : 'on');
