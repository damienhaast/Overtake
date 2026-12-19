import { SECTORS, formatDelta, formatLap, formatSector, type LapTimer, type SectorRating } from '../track/lapTimer';

/**
 * Rondetijd-paneel linksboven, in dezelfde stijl als de snelheidsmeter (donker glas, wit, tabulaire
 * cijfers):
 *  - kop: rondenummer (of "Uitloopronde") en kort het verschil bij een split of aan het eind van de ronde;
 *  - de lopende rondetijd, groot;
 *  - drie sectorregels met een balkje: gevuld in de kleur van de sector als je hem gehad hebt
 *    (paars = snelste ooit, groen = sneller dan in je beste ronde, geel = langzamer), wit en
 *    meelopend in de sector waar je nu rijdt (t.o.v. die sector in je beste ronde), leeg en gedimd
 *    (met de tijd van de vorige ronde) voor wat nog komt;
 *  - onderaan vorige, beste en ideale ronde (som van je snelste sectoren).
 * Ongeldige ronde (vier wielen buiten de witte lijn): rode melding, kop "ongeldig", tijd en
 * sectoren grijs/doorgestreept.
 */
const CSS = `
.laps { position: fixed; z-index: 5; top: max(16px, env(safe-area-inset-top)); left: max(16px, env(safe-area-inset-left));
  width: 244px; padding: 12px 14px 10px; border-radius: 10px; background: #000000a0; color: #fff; box-sizing: border-box;
  font: 500 12px/1.2 system-ui, sans-serif; font-variant-numeric: tabular-nums; pointer-events: none; user-select: none; }
@media (pointer: coarse) { .laps { top: calc(max(16px, env(safe-area-inset-top)) + 52px); } }
.laps__head { display: flex; align-items: center; justify-content: space-between; gap: 8px; height: 20px; white-space: nowrap; }
.laps__label { font-size: 11px; font-weight: 600; letter-spacing: 0.08em; text-transform: uppercase; opacity: 0.6; }
.laps__delta { white-space: nowrap; font-size: 12px; font-weight: 700; padding: 3px 7px; border-radius: 4px; }
.laps__delta.faster { background: #3ddc84; color: #111; }
.laps__delta.slower { background: #ff3b30; }
.laps__delta.limits { background: #ff3b30; font-size: 11px; letter-spacing: 0.04em; text-transform: uppercase; }
.laps__delta[hidden] { display: none; }
.laps.invalid .laps__head .laps__label { color: #ff6b6b; opacity: 1; }
.laps.invalid .laps__now { color: #ffffff80; text-decoration: line-through; text-decoration-color: #ff3b30; text-decoration-thickness: 3px; }
.laps__sector.invalid .laps__fill { background: #ffffff59; }
.laps__sector.invalid .laps__time { color: #ffffff80; text-decoration: line-through; text-decoration-color: #ff3b30; }
.laps__last.invalid { color: #ffffff80; text-decoration: line-through; text-decoration-color: #ff3b30; }
.laps__now { margin-top: 2px; font-size: 34px; font-weight: 700; line-height: 1.05; letter-spacing: -0.01em; }
.laps__now.idle { opacity: 0.4; }
.laps__sectors { margin-top: 10px; display: flex; flex-direction: column; gap: 6px; }
.laps__sector { display: grid; grid-template-columns: 20px 1fr 52px 42px; align-items: center; gap: 8px; }
.laps__sector b { font-size: 11px; font-weight: 700; opacity: 0.6; }
.laps__track { height: 4px; border-radius: 2px; background: #ffffff1f; overflow: hidden; }
.laps__fill { height: 100%; width: 100%; border-radius: 2px; background: #fff; transform-origin: left; transform: scaleX(0); }
.laps__time { text-align: right; font-weight: 600; }
.laps__diff { text-align: right; font-size: 11px; font-weight: 600; }
.laps__diff.faster { color: #3ddc84; }
.laps__diff.slower { color: #ff6b6b; }
.laps__sector.old .laps__time { opacity: 0.4; }
.laps__sector.purple .laps__fill { background: #b061ff; }
.laps__sector.green .laps__fill { background: #3ddc84; }
.laps__sector.yellow .laps__fill { background: #ffd60a; }
.laps__sector.purple .laps__time { color: #d2a6ff; }
.laps__sector.green .laps__time { color: #8af0b8; }
.laps__sector.yellow .laps__time { color: #ffe680; }
.laps__foot { margin-top: 10px; padding-top: 8px; border-top: 1px solid #ffffff1f; display: grid; grid-template-columns: repeat(3, 1fr); gap: 6px; }
.laps__item { display: flex; flex-direction: column; gap: 3px; }
.laps__item .laps__label { font-size: 10px; }
.laps__item span:last-child { font-size: 12px; font-weight: 600; }
`;

/** Hoe lang het verschil na een split of ronde in beeld blijft (s). */
const DELTA_SHOW = 6;

interface SectorEl {
  el: HTMLDivElement;
  fill: HTMLDivElement;
  time: HTMLSpanElement;
  diff: HTMLSpanElement;
  key: string;
  scale: number;
}

export class LapHud {
  private readonly root: HTMLDivElement;
  private readonly style: HTMLStyleElement;
  private readonly label: HTMLSpanElement;
  private readonly now: HTMLDivElement;
  private readonly last: HTMLSpanElement;
  private readonly best: HTMLSpanElement;
  private readonly ideal: HTMLSpanElement;
  private readonly delta: HTMLSpanElement;
  private readonly sectorEls: SectorEl[] = [];
  private seen = -1;
  private seenSplits = -1;
  private seenInvalid = -1;
  private deltaUntil = 0;
  private prevText = '';
  private prevLabel = '';

  constructor(parent: HTMLElement) {
    this.style = document.createElement('style');
    this.style.textContent = CSS;
    document.head.appendChild(this.style);
    this.root = document.createElement('div');
    this.root.className = 'laps';
    const sectorRows = Array.from({ length: SECTORS }, (_, k) => `
        <div class="laps__sector"><b>S${k + 1}</b><div class="laps__track"><div class="laps__fill"></div></div>
          <span class="laps__time"></span><span class="laps__diff"></span></div>`).join('');
    this.root.innerHTML = `
      <div class="laps__head"><span class="laps__label"></span><span class="laps__delta" hidden></span></div>
      <div class="laps__now idle"></div>
      <div class="laps__sectors">${sectorRows}</div>
      <div class="laps__foot">
        <div class="laps__item"><span class="laps__label">Vorige</span><span class="laps__last"></span></div>
        <div class="laps__item"><span class="laps__label">Beste</span><span class="laps__best"></span></div>
        <div class="laps__item"><span class="laps__label">Ideaal</span><span class="laps__ideal"></span></div>
      </div>`;
    parent.appendChild(this.root);
    const q = <T extends HTMLElement>(sel: string, from: ParentNode = this.root) => from.querySelector<T>(sel)!;
    this.label = q('.laps__head .laps__label');
    this.now = q('.laps__now');
    this.last = q('.laps__last');
    this.best = q('.laps__best');
    this.ideal = q('.laps__ideal');
    this.delta = q('.laps__delta');
    for (const el of this.root.querySelectorAll<HTMLDivElement>('.laps__sector')) {
      this.sectorEls.push({ el, fill: q('.laps__fill', el), time: q('.laps__time', el), diff: q('.laps__diff', el), key: '', scale: -1 });
    }
  }

  /** Eén keer per frame; `time` = performance.now() / 1000. */
  update(t: LapTimer, time: number) {
    if (this.seen !== t.completed) {
      // Nieuwe ronde binnen (of eerste update): vaste waarden en het verschil bijwerken.
      if (this.seen >= 0 && t.lastDelta !== null) this.showDelta(t.lastDelta, time);
      this.seen = t.completed;
      this.last.textContent = formatLap(t.last);
      this.last.classList.toggle('invalid', t.lastInvalid);
      this.best.textContent = formatLap(t.best);
      this.ideal.textContent = formatLap(t.idealLap);
    }
    if (this.seenSplits !== t.splits) {
      // Tussentijd: verschil met dezelfde split in je beste ronde.
      if (this.seenSplits >= 0 && t.splitDelta !== null) this.showDelta(t.splitDelta, time);
      this.seenSplits = t.splits;
    }
    if (this.seenInvalid !== t.invalidations) {
      if (this.seenInvalid >= 0) this.showMessage('Track limits', 'limits', time);
      this.seenInvalid = t.invalidations;
    }
    if (!this.delta.hidden && time > this.deltaUntil) this.delta.hidden = true;

    const invalid = t.current === null ? false : t.invalid;
    this.root.classList.toggle('invalid', invalid);
    const label = t.current === null ? 'Uitloopronde' : `Ronde ${t.completed + 1}${invalid ? ' · ongeldig' : ''}`;
    if (label !== this.prevLabel) this.label.textContent = this.prevLabel = label;
    // Op honderdsten tonen tijdens de ronde (rustiger dan duizendsten).
    const text = t.current === null ? formatLap(t.last) : formatLap(t.current).slice(0, -1);
    if (text !== this.prevText) {
      this.prevText = text;
      this.now.textContent = text;
      this.now.classList.toggle('idle', t.current === null);
    }
    this.updateSectors(t);
  }

  private showDelta(d: number, time: number) {
    this.showMessage(formatDelta(d), d <= 0 ? 'faster' : 'slower', time);
  }

  private showMessage(text: string, cls: string, time: number) {
    this.delta.textContent = text;
    this.delta.className = `laps__delta ${cls}`;
    this.delta.hidden = false;
    this.deltaUntil = time + DELTA_SHOW;
  }

  private updateSectors(t: LapTimer) {
    const active = t.activeSector;
    const ref = t.bestLapSectors;
    for (let k = 0; k < SECTORS; k++) {
      const s = this.sectorEls[k];
      const running = t.current !== null;
      const done = running && t.sectors[k] !== null;
      let cls = 'laps__sector';
      let text: string;
      let diff = '';
      let diffCls = '';
      let scale: number;
      if (done) {
        const v = t.sectors[k]!;
        cls += ` ${t.ratings[k] ?? ''}`;
        text = formatSector(v);
        scale = 1;
        if (ref && t.ratings[k] !== 'invalid') {
          const d = v - ref[k];
          diff = formatDelta(d).slice(0, -1);
          diffCls = d <= 0 ? 'faster' : 'slower';
        }
      } else if (k === active) {
        // Lopende sector: tijd loopt mee, balkje t.o.v. die sector in je beste ronde.
        const v = t.sectorTime ?? 0;
        if (t.ratings[k] === 'invalid') cls += ' invalid';
        text = formatSector(v).slice(0, -1);
        scale = ref ? Math.min(1, v / ref[k]) : 0;
      } else {
        // Nog niet gereden (of geen lopende ronde): de vorige ronde, gedimd.
        const rating: SectorRating | null = t.lastRatings[k];
        cls += running ? ' old' : ` old ${rating ?? ''}`;
        text = formatSector(t.lastSectors[k]);
        scale = running ? 0 : t.lastSectors[k] !== null ? 1 : 0;
      }
      if (Math.abs(scale - s.scale) > 0.002) {
        s.scale = scale;
        s.fill.style.transform = `scaleX(${scale})`;
      }
      const key = `${cls}|${text}|${diff}|${diffCls}`;
      if (key === s.key) continue;
      s.key = key;
      s.el.className = cls;
      s.time.textContent = text;
      s.diff.textContent = diff;
      s.diff.className = `laps__diff ${diffCls}`;
    }
  }

  dispose() {
    this.root.remove();
    this.style.remove();
  }
}
