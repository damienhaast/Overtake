import { formatLap } from '../track/lapTimer';
import { RACE_LAPS } from '../net/multiplayer';
import { esc } from './html';

/**
 * Sessie-weergave online (alleen in een lobby):
 *  - balk middenboven: fase (vrij rijden / kwalificatie / race / uitslag), timer of ronde, en voor de
 *    lobbybeheerder de knoppen (kwalificatie starten of beëindigen, race stoppen);
 *  - standen rechts: kwalificatietijden of de racevolgorde (op een telefoon ingeklapt tot top 3 + jij);
 *  - startlichten: vijf rode lampen, daarna uit = racen;
 *  - uitslag (kwalificatie of race) als venster in het midden, met voor de beheerder "race starten"
 *    (aantal ronden), "nieuwe kwalificatie" en "vrij rijden";
 *  - korte meldingen in beeld (kwalificatie gestart, finish).
 */
const CSS = `
.sbar { position: fixed; z-index: 5; top: max(12px, env(safe-area-inset-top)); left: 50%; transform: translateX(-50%);
  display: flex; align-items: center; gap: 10px; max-width: calc(100vw - 24px); box-sizing: border-box; padding: 6px 6px 6px 14px; border-radius: 10px;
  background: #000000a0; color: #fff; font: 600 12px/1.2 system-ui, sans-serif; font-variant-numeric: tabular-nums; user-select: none; white-space: nowrap; }
.sbar[hidden], .stand[hidden], .slights[hidden], .sres[hidden], .sbanner[hidden] { display: none; }
.sbar__phase { font-size: 11px; letter-spacing: 0.08em; text-transform: uppercase; opacity: 0.7; }
.sbar__phase.live { color: #ff5a4f; opacity: 1; }
.sbar__info { font-size: 15px; font-weight: 700; }
.sbar__info:empty { display: none; }
.sbtn { cursor: pointer; height: 30px; padding: 0 12px; border: 1px solid #ffffff40; border-radius: 7px; background: #ffffff14; color: #fff;
  font: 700 11px/1 system-ui, sans-serif; letter-spacing: 0.06em; text-transform: uppercase; white-space: nowrap; touch-action: manipulation; }
.sbtn:hover, .sbtn:focus-visible { background: #ffffff2e; outline: none; }
.sbtn.primary { background: #e10600; border-color: #e10600; }
.sbtn.primary:hover, .sbtn.primary:focus-visible { background: #ff2a1f; }
.sbtn[hidden] { display: none; }
body:has(.fps-counter:not([hidden])) .sbar { top: calc(max(12px, env(safe-area-inset-top)) + 34px); }

.stand { position: fixed; z-index: 5; right: max(12px, env(safe-area-inset-right)); top: calc(max(12px, env(safe-area-inset-top)) + 50px);
  width: 230px; padding: 8px 10px; border-radius: 10px; box-sizing: border-box; background: #000000a0; color: #fff;
  font: 500 12px/1.2 system-ui, sans-serif; font-variant-numeric: tabular-nums; user-select: none; cursor: pointer; }
.stand__title { font-size: 10px; font-weight: 700; letter-spacing: 0.08em; text-transform: uppercase; opacity: 0.6; margin-bottom: 4px; }
.stand ol { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 2px; }
.stand li { display: grid; grid-template-columns: 22px 1fr auto; gap: 6px; padding: 3px 4px; border-radius: 5px; }
.stand li.me { background: #ffffff24; }
.stand li.gap { grid-template-columns: 1fr; text-align: center; opacity: 0.4; padding: 0; }
.stand li b { font-weight: 700; opacity: 0.7; }
.stand li span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.stand li i { font-style: normal; font-weight: 600; }
.stand li.done i { color: #8af0b8; }

.slights { position: fixed; z-index: 6; top: 22%; left: 50%; transform: translateX(-50%); display: flex; gap: 10px; padding: 12px 14px;
  border-radius: 14px; background: #000000c0; pointer-events: none; }
.slights i { width: 34px; height: 34px; border-radius: 50%; background: #2a0d0c; box-shadow: inset 0 0 0 2px #ffffff14; }
.slights i.on { background: radial-gradient(circle at 40% 35%, #ff8a80, #e10600 55%, #8a0400); box-shadow: 0 0 18px #ff1a0aa0; }

.sbanner { position: fixed; z-index: 6; top: 30%; left: 50%; transform: translateX(-50%); padding: 10px 22px; border-radius: 12px;
  background: #000000c0; color: #fff; font: italic 800 26px/1.1 system-ui, sans-serif; letter-spacing: 0.02em; text-align: center;
  pointer-events: none; white-space: nowrap; transition: opacity 0.4s; }
.sbanner small { display: block; margin-top: 4px; font: 600 13px/1.2 system-ui, sans-serif; opacity: 0.75; }
.sbanner.fade { opacity: 0; }

.sres { position: fixed; z-index: 6; inset: 0; display: grid; place-items: center; padding: 16px; box-sizing: border-box; background: #0000008a; }
.sres__panel { width: min(520px, 100%); max-height: calc(100dvh - 32px); overflow: auto; padding: 18px 18px 16px; border-radius: 14px; box-sizing: border-box;
  background: #111214f2; border: 1px solid #ffffff1f; color: #fff; font: 500 13px/1.3 system-ui, sans-serif; font-variant-numeric: tabular-nums; }
.sres h2 { margin: 0 0 12px; font: italic 800 22px/1.1 system-ui, sans-serif; text-transform: uppercase; }
.sres table { width: 100%; border-collapse: collapse; }
.sres td { padding: 6px 4px; border-top: 1px solid #ffffff14; }
.sres td:first-child { width: 28px; font-weight: 800; opacity: 0.7; }
.sres td.t { text-align: right; font-weight: 700; }
.sres td.g { text-align: right; width: 76px; opacity: 0.6; }
.sres tr.me td { background: #ffffff14; }
.sres tr.p1 td:first-child { color: #ffd60a; opacity: 1; }
.sres__foot { margin-top: 14px; display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.sres__foot .grow { flex: 1; }
.sres__laps { display: inline-flex; align-items: center; gap: 6px; font-size: 12px; opacity: 0.9; }
.sres__laps select { height: 30px; border-radius: 7px; border: 1px solid #ffffff40; background: #000; color: #fff; font: 600 13px system-ui, sans-serif; padding: 0 6px; }
.sres__wait { font-size: 12px; opacity: 0.6; }

@media (max-width: 760px), (max-height: 500px) {
  .sbar { padding: 4px 4px 4px 10px; gap: 8px; }
  .sbar__info { font-size: 13px; }
  .sbtn { height: 28px; padding: 0 9px; font-size: 10px; }
  .stand { width: 172px; top: auto; bottom: auto; top: calc(max(8px, env(safe-area-inset-top)) + 44px); font-size: 11px; padding: 6px 8px; }
  .stand li { grid-template-columns: 18px 1fr auto; padding: 2px 3px; }
  .stand:not(.open) li.far { display: none; }
  .slights i { width: 26px; height: 26px; }
  .slights { gap: 7px; padding: 9px 10px; top: 18%; }
  .sbanner { font-size: 20px; }
}
`;

export interface StandingRow {
  id: number;
  name: string;
  /** Rechts: tijd, gat of ronde. */
  value: string;
  me: boolean;
  done?: boolean;
}

export interface ResultRow {
  name: string;
  time: string;
  gap: string;
  me: boolean;
}

export interface SessionActions {
  startQuali(): void;
  endQuali(): void;
  startRace(laps: number): void;
  endRace(): void;
  free(): void;
}

export class SessionHud {
  private readonly style: HTMLStyleElement;
  private readonly bar: HTMLDivElement;
  private readonly phase: HTMLSpanElement;
  private readonly info: HTMLSpanElement;
  private readonly buttons: HTMLDivElement;
  private readonly stand: HTMLDivElement;
  private readonly lights: HTMLDivElement;
  private readonly banner: HTMLDivElement;
  private readonly results: HTMLDivElement;
  private bannerTimer = 0;
  private barKey = '';
  private standKey = '';
  private resultsKey = '';
  /** Laatst gekozen aantal ronden (beheerder). */
  private laps = 5;
  /** Uitslag weggeklikt (tot de volgende uitslag). */
  private resultsClosed = '';

  constructor(
    parent: HTMLElement,
    private readonly actions: SessionActions,
  ) {
    this.style = document.createElement('style');
    this.style.textContent = CSS;
    document.head.appendChild(this.style);
    const div = (cls: string) => {
      const d = document.createElement('div');
      d.className = cls;
      d.hidden = true;
      parent.appendChild(d);
      return d;
    };
    this.bar = div('sbar');
    this.bar.innerHTML = '<span class="sbar__phase"></span><span class="sbar__info"></span><div class="sbar__btns" style="display:flex;gap:6px"></div>';
    this.phase = this.bar.children[0] as HTMLSpanElement;
    this.info = this.bar.children[1] as HTMLSpanElement;
    this.buttons = this.bar.children[2] as HTMLDivElement;
    this.stand = div('stand');
    this.stand.addEventListener('click', () => this.stand.classList.toggle('open'));
    this.lights = div('slights');
    this.lights.innerHTML = '<i></i><i></i><i></i><i></i><i></i>';
    this.banner = div('sbanner');
    this.results = div('sres');
    this.results.addEventListener('click', (e) => this.onResultsClick(e));
    this.results.addEventListener('change', (e) => {
      const t = e.target as HTMLSelectElement;
      if (t.dataset.laps !== undefined) this.laps = Number(t.value);
    });
    this.buttons.addEventListener('click', (e) => {
      const act = (e.target as HTMLElement).closest<HTMLElement>('[data-act]')?.dataset.act;
      if (act === 'quali') this.actions.startQuali();
      else if (act === 'endQuali' && confirm('Kwalificatie nu beëindigen? De tijden tot nu toe tellen.')) this.actions.endQuali();
      else if (act === 'endRace' && confirm('Race stoppen? De uitslag komt meteen in beeld.')) this.actions.endRace();
      else if (act === 'results') {
        this.resultsClosed = '';
        this.resultsKey = '';
        this.results.hidden = false;
      }
    });
  }

  /** Balk middenboven. `buttons`: [actie, label, primair?]. */
  setBar(visible: boolean, phase = '', info = '', live = false, buttons: [string, string, boolean?][] = []) {
    this.bar.hidden = !visible;
    if (!visible) return;
    const key = `${phase}|${live}|${buttons.map((b) => b.join(':')).join(',')}`;
    if (this.info.textContent !== info) this.info.textContent = info;
    if (key === this.barKey) return;
    this.barKey = key;
    this.phase.textContent = phase;
    this.phase.classList.toggle('live', live);
    this.buttons.innerHTML = buttons.map(([act, label, primary]) => `<button type="button" class="sbtn${primary ? ' primary' : ''}" data-act="${act}">${esc(label)}</button>`).join('');
  }

  /** Standen rechts; op een smal scherm alleen top 3 en jij (tik = alles). */
  setStandings(title: string | null, rows: StandingRow[] = []) {
    this.stand.hidden = !title || !rows.length;
    if (this.stand.hidden) return;
    const key = title + JSON.stringify(rows);
    if (key === this.standKey) return;
    this.standKey = key;
    const meAt = rows.findIndex((r) => r.me);
    let html = '';
    rows.forEach((r, i) => {
      const far = i >= 3 && i !== meAt;
      if (i === 3 && meAt > 3) html += '<li class="gap far-gap">…</li>';
      html += `<li class="${r.me ? 'me' : ''}${far ? ' far' : ''}${r.done ? ' done' : ''}"><b>${i + 1}</b><span>${esc(r.name)}</span><i>${esc(r.value)}</i></li>`;
    });
    this.stand.innerHTML = `<div class="stand__title">${esc(title!)}</div><ol>${html}</ol>`;
  }

  /** Startlichten: aantal aan (0–5), of null = weg. */
  setLights(on: number | null) {
    this.lights.hidden = on === null;
    if (on === null) return;
    [...this.lights.children].forEach((l, i) => l.classList.toggle('on', i < on));
  }

  /** Korte melding in beeld. */
  flash(title: string, sub = '', seconds = 3) {
    window.clearTimeout(this.bannerTimer);
    this.banner.innerHTML = `${esc(title)}${sub ? `<small>${esc(sub)}</small>` : ''}`;
    this.banner.hidden = false;
    this.banner.classList.remove('fade');
    this.bannerTimer = window.setTimeout(() => {
      this.banner.classList.add('fade');
      this.bannerTimer = window.setTimeout(() => (this.banner.hidden = true), 400);
    }, seconds * 1000);
  }

  /**
   * Uitslag in het midden (null = weg). `id` onderscheidt uitslagen: wie er een wegklikt, ziet
   * de volgende weer vanzelf.
   */
  setResults(id: string | null, title = '', rows: ResultRow[] = [], host = false, hostName = '', kind: 'quali' | 'race' = 'quali') {
    if (!id) {
      this.results.hidden = true;
      this.resultsKey = '';
      return;
    }
    if (this.resultsClosed === id) {
      this.results.hidden = true;
      return;
    }
    this.results.hidden = false;
    const key = id + JSON.stringify(rows) + host;
    if (key === this.resultsKey) return;
    this.resultsKey = key;
    const body = rows.length
      ? rows.map((r, i) => `<tr class="${r.me ? 'me' : ''}${i === 0 ? ' p1' : ''}"><td>${i + 1}</td><td>${esc(r.name)}</td><td class="t">${esc(r.time)}</td><td class="g">${esc(r.gap)}</td></tr>`).join('')
      : '<tr><td></td><td colspan="3">Niemand heeft een tijd gezet.</td></tr>';
    const options = RACE_LAPS.map((n) => `<option value="${n}"${n === this.laps ? ' selected' : ''}>${n}</option>`).join('');
    const foot = host
      ? `<label class="sres__laps">Ronden <select data-laps>${options}</select></label>
         <button type="button" class="sbtn primary" data-act="race">${kind === 'quali' ? 'Race starten' : 'Nog een race'}</button>
         <span class="grow"></span>
         <button type="button" class="sbtn" data-act="quali">Nieuwe kwalificatie</button>
         <button type="button" class="sbtn" data-act="free">Vrij rijden</button>`
      : `<span class="sres__wait">${esc(hostName)} (beheerder) start ${kind === 'quali' ? 'de race' : 'de volgende sessie'}.</span><span class="grow"></span>`;
    this.results.innerHTML = `<div class="sres__panel" role="dialog" aria-label="${esc(title)}"><h2>${esc(title)}</h2>
      <table>${body}</table>
      <div class="sres__foot">${foot}<button type="button" class="sbtn" data-act="close" data-id="${esc(id)}">Sluiten</button></div></div>`;
  }

  dispose() {
    window.clearTimeout(this.bannerTimer);
    for (const e of [this.bar, this.stand, this.lights, this.banner, this.results]) e.remove();
    this.style.remove();
  }

  private onResultsClick(e: Event) {
    const btn = (e.target as HTMLElement).closest<HTMLElement>('[data-act]');
    if (!btn) return;
    const act = btn.dataset.act;
    if (act === 'close') {
      this.resultsClosed = btn.dataset.id ?? '';
      this.results.hidden = true;
    } else if (act === 'race') this.actions.startRace(this.laps);
    else if (act === 'quali') this.actions.startQuali();
    else if (act === 'free') this.actions.free();
  }
}

/** Tijd in ms als rondetijd (1:45.123). */
export const fmtMs = (ms: number) => formatLap(ms / 1000);
