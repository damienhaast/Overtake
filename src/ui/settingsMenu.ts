import { DEFAULT_GRAPHICS, PRESETS, matchPreset, type GraphicsSettings, type PresetName } from '../render/graphicsSettings';
import { CONTROLS, TOUCH_CONTROLS } from '../input/input';
import { fullscreen } from './fullscreen';

type Key = keyof GraphicsSettings;
/** Alleen bruikbaar als deze schakelaar aan (of met `!` uit) staat; bij een lijst alle voorwaarden. */
type Requires = Key | `!${Key}`;

/** `nightKey`: 's nachts bedient dezelfde regel deze instelling (eigen waarde voor dag en nacht). */
type Common = { key: Key; nightKey?: Key; label: string; hint?: string; requires?: Requires | Requires[] };
type Control =
  | (Common & { kind: 'toggle' })
  | (Common & { kind: 'select'; options: { value: number; label: string }[] })
  | (Common & { kind: 'range'; min: number; max: number; step: number; format: (v: number) => string });

interface Section {
  title: string;
  controls: Control[];
}

/** Keuze van het circuit (niet opgeslagen in de grafische instellingen; wisselen laadt opnieuw). */
export interface SessionOptions {
  circuits: { id: string; name: string }[];
  current: string;
  onCircuit(id: string): void;
  /** Trilsterkte (controller en telefoon). */
  vibration?: { levels: readonly { label: string; value: number }[]; get(): number; set(v: number): void };
}

const pct = (v: number) => `${Math.round(v * 100)}%`;
const deg = (v: number) => `${v}°`;

/** Submenu (tabblad) met eigen secties; extra inhoud (circuit, presets, besturing) via de vlaggen. */
interface Tab {
  id: string;
  title: string;
  /** Uitleg bovenaan het tabblad. */
  intro?: string;
  /** Sessiekeuzes (circuit, dag/nacht, trillen) bovenaan. */
  session?: boolean;
  /** Kwaliteitspresets bovenaan. */
  presets?: boolean;
  /** Besturingstabellen (alleen-lezen). */
  keys?: boolean;
  sections: Section[];
}

const x2 = (v: number) => `${v.toFixed(2)}×`;
const signed = (v: number) => (v > 0 ? `+${v.toFixed(2)}` : v.toFixed(2));

const TABS: Tab[] = [
  {
    id: 'spel',
    title: 'Spel',
    session: true,
    sections: [
      {
        title: 'Rijhulp',
        controls: [
          { kind: 'toggle', key: 'racingLine', label: 'Ideale lijn', hint: 'Groen gas · geel los · rood remmen · ook met L' },
          { kind: 'toggle', key: 'racingLineCornersOnly', label: 'Alleen in de bochten', hint: 'Rechte stukken zonder pijlen', requires: 'racingLine' },
          { kind: 'toggle', key: 'ghost', label: 'Ghost car', hint: 'Je beste ronde rijdt doorzichtig mee · ook met H' },
        ],
      },
      {
        title: 'Scherm',
        controls: [{ kind: 'toggle', key: 'showFps', label: 'FPS-teller', hint: 'Ook met F' }],
      },
    ],
  },
  {
    id: 'kwaliteit',
    title: 'Kwaliteit',
    intro: 'Bepaalt de snelheid (FPS). Een preset zet alleen deze instellingen; je stijl blijft staan.',
    presets: true,
    sections: [
      {
        title: 'Resolutie',
        controls: [
          { kind: 'range', key: 'resolution', label: 'Renderschaal', hint: 'Lager = sneller, waziger', min: 0.4, max: 1, step: 0.05, format: pct },
          { kind: 'toggle', key: 'autoResolution', label: 'Schermsnelheid aanhouden', hint: 'Verlaagt de resolutie (tot 70%) als je scherm anders niet bij te houden is' },
          { kind: 'select', key: 'maxPixelRatio', label: 'Max. pixeldichtheid', hint: 'Voor hoge-DPI-schermen', options: [1, 1.5, 2, 3].map((v) => ({ value: v, label: `${v}×` })) },
          { kind: 'toggle', key: 'antialias', label: 'Anti-aliasing (MSAA 4×)', hint: 'Gladde randen' },
          { kind: 'select', key: 'anisotropy', label: 'Texturefiltering', hint: 'Scherpe textures onder een hoek', options: [1, 2, 4, 8, 16].map((v) => ({ value: v, label: v === 1 ? 'Uit' : `${v}×` })) },
        ],
      },
      {
        title: 'Schaduw',
        controls: [
          { kind: 'toggle', key: 'shadows', label: 'Schaduw van de auto', hint: 'Op de baan en op de auto zelf' },
          { kind: 'select', key: 'shadowMapSize', label: 'Scherpte', options: [1024, 2048, 4096].map((v) => ({ value: v, label: `${v} px` })), requires: 'shadows' },
          { kind: 'range', key: 'shadowSoftness', label: 'Zachtheid', hint: 'Vervaging van de schaduwrand', min: 1, max: 8, step: 1, format: String, requires: 'shadows' },
          { kind: 'toggle', key: 'circuitShadows', label: 'Schaduw van het circuit', hint: 'Tunnel, gebouwen, muren en masten' },
        ],
      },
    ],
  },
  {
    id: 'licht',
    title: 'Licht',
    intro: 'Hoeveel licht er is en waar het vandaan komt. 1,00× = standaard.',
    sections: [
      {
        title: 'Zon',
        controls: [
          { kind: 'range', key: 'sunStrength', label: 'Zonlicht', hint: 'Direct licht van de zon', min: 0.25, max: 2, step: 0.05, format: x2, requires: '!night' },
          { kind: 'range', key: 'sunElevation', label: 'Hoogte', hint: 'Alleen met berekende lucht', min: 3, max: 85, step: 1, format: deg, requires: ['!hdriSky', '!night'] },
          { kind: 'range', key: 'sunAzimuth', label: 'Richting', min: 0, max: 355, step: 5, format: deg, requires: '!night' },
        ],
      },
      {
        title: 'Omgeving',
        controls: [
          { kind: 'range', key: 'ambient', nightKey: 'ambientNight', label: 'Omgevingslicht', hint: 'Licht uit de lucht', min: 0, max: 3, step: 0.05, format: x2 },
          { kind: 'range', key: 'contactShadow', label: 'Contactschaduw', hint: 'Zachte donkere vlek onder de auto', min: 0, max: 2, step: 0.05, format: pct },
          { kind: 'range', key: 'trackLightStrength', label: 'Lichtmasten', hint: 'Alleen \'s nachts', min: 0.25, max: 3, step: 0.05, format: x2, requires: 'night' },
        ],
      },
    ],
  },
  {
    id: 'lucht',
    title: 'Lucht',
    intro: 'Achtergrond, reflecties en atmosfeer.',
    sections: [
      {
        title: 'Lucht',
        controls: [
          { kind: 'toggle', key: 'hdriSky', label: 'Fotolucht (HDRI)', hint: 'Uit = berekende lucht (zonhoogte instelbaar)', requires: '!night' },
          { kind: 'range', key: 'haze', nightKey: 'hazeNight', label: 'Luchtperspectief (haze)', hint: 'Verre dingen vervagen in de horizon', min: 0, max: 3, step: 0.05, format: x2 },
        ],
      },
      {
        title: 'Reflecties auto',
        controls: [
          { kind: 'toggle', key: 'studioReflections', label: 'Studio-reflecties', hint: 'Lak zoals in Blender/Cycles · uit = de lucht', requires: '!night' },
          { kind: 'range', key: 'carReflections', label: 'Sterkte', min: 0, max: 2.5, step: 0.05, format: x2, requires: ['studioReflections', '!night'] },
        ],
      },
    ],
  },
  {
    id: 'stijl',
    title: 'Stijl',
    intro: 'Kleur en sfeer van het beeld. Dag en nacht hebben elk hun eigen waarden.',
    sections: [
      {
        title: 'Toon',
        controls: [
          {
            kind: 'select', key: 'toneMapping', label: 'Tone mapping', hint: 'Hoe fel licht naar schermkleur gaat',
            options: [
              { value: 6, label: 'AgX (filmisch)' },
              { value: 4, label: 'ACES (contrastrijk)' },
              { value: 7, label: 'Neutraal (Khronos)' },
              { value: 2, label: 'Reinhard (zacht)' },
            ],
          },
          { kind: 'range', key: 'exposure', nightKey: 'exposureNight', label: 'Belichting', min: 0.5, max: 2.5, step: 0.05, format: (v) => v.toFixed(2) },
          { kind: 'range', key: 'contrast', nightKey: 'contrastNight', label: 'Contrast', min: 0.7, max: 1.5, step: 0.01, format: (v) => v.toFixed(2) },
        ],
      },
      {
        title: 'Kleur',
        controls: [
          { kind: 'range', key: 'saturation', nightKey: 'saturationNight', label: 'Verzadiging', hint: '0 = zwart-wit', min: 0, max: 1.6, step: 0.02, format: pct },
          { kind: 'range', key: 'warmth', nightKey: 'warmthNight', label: 'Warmte', hint: '− koel/blauw · + warm/oranje', min: -1, max: 1, step: 0.05, format: signed },
        ],
      },
      {
        title: 'Gloed',
        controls: [
          { kind: 'toggle', key: 'bloom', label: 'Bloom', hint: 'Gloed rond lampen en felle reflecties' },
          { kind: 'range', key: 'bloomStrength', nightKey: 'bloomStrengthNight', label: 'Sterkte', min: 0, max: 1.5, step: 0.02, format: (v) => v.toFixed(2), requires: 'bloom' },
          { kind: 'range', key: 'bloomThreshold', nightKey: 'bloomThresholdNight', label: 'Drempel', hint: 'Lager = meer dingen gloeien', min: 0.2, max: 6, step: 0.1, format: (v) => v.toFixed(1), requires: 'bloom' },
        ],
      },
    ],
  },
  { id: 'besturing', title: 'Besturing', keys: true, sections: [] },
];

const PRESET_LABELS: Record<PresetName, string> = { laag: 'Laag', medium: 'Medium', hoog: 'Hoog', ultra: 'Ultra' };

/** Zelfde beeldtaal als de HUD: zwart glas, wit, kleine hoofdletterlabels, chips voor keuzes. */
const CSS = `
.ot-ui { --ink: #fff; --ink-muted: #ffffffa6; --ink-subtle: #ffffff73; --line: #ffffff1f; --chip: #ffffff33;
  --glass: #000000a0; --font: system-ui, sans-serif; --mono: ui-monospace, Consolas, monospace; }
.toolbar { position: fixed; z-index: 6; top: max(16px, env(safe-area-inset-top)); right: max(16px, env(safe-area-inset-right));
  display: flex; gap: 8px; }
.settings-button { cursor: pointer; min-width: 34px; height: 31px; padding: 0 14px; border: 0; border-radius: 10px; background: var(--glass); color: var(--ink);
  font: 700 11px/1 var(--font); letter-spacing: 0.06em; text-transform: uppercase; touch-action: manipulation; -webkit-tap-highlight-color: transparent; }
.settings-button.icon { padding: 0; width: 34px; font-size: 16px; letter-spacing: 0; }
.settings-button[hidden] { display: none; }
.settings-button:hover { background: #000000c8; }
.settings-button:focus-visible { outline: 2px solid #fff; outline-offset: 2px; }
.settings { position: fixed; inset: 0; z-index: 7; display: grid; place-items: center; padding: 16px; background: #00000066;
  color: var(--ink); font: 500 13px/1.2 var(--font); font-variant-numeric: tabular-nums; }
.settings[hidden] { display: none; }
.settings__panel { display: flex; flex-direction: column; width: min(720px, 100%); max-height: min(820px, 100%);
  border-radius: 10px; background: #000000c8; backdrop-filter: blur(14px); overflow: hidden; }
.settings__header { display: flex; align-items: center; justify-content: space-between; padding: 14px 16px; border-bottom: 1px solid var(--line); }
.settings__header h2 { margin: 0; font: 700 16px/1 var(--font); }
.settings__close { width: 32px; height: 32px; border: 1px solid var(--chip); border-radius: 6px; background: transparent;
  color: var(--ink); font-size: 13px; cursor: pointer; }
.settings__close:hover { background: #ffffff14; }
.settings__tabs { display: flex; gap: 2px; padding: 0 12px; border-bottom: 1px solid var(--line); overflow-x: auto; scrollbar-width: none; }
.settings__tab { flex: none; height: 38px; padding: 0 12px; border: 0; border-bottom: 2px solid transparent; background: transparent;
  color: var(--ink-subtle); font: 700 11px/1 var(--font); letter-spacing: 0.06em; text-transform: uppercase; cursor: pointer; }
.settings__tab:hover { color: var(--ink); }
.settings__tab[aria-selected='true'] { color: var(--ink); border-bottom-color: #fff; }
.settings__scroll { overflow-y: auto; padding: 4px 16px 12px; min-height: min(420px, 60vh); }
.settings__page[hidden] { display: none; }
.settings__intro { margin: 12px 0 0; font-size: 12px; color: var(--ink-muted); }
.settings__mode { margin: 6px 0 0; font-size: 11px; color: #ffb020; }
.settings__session { display: grid; grid-template-columns: repeat(auto-fit, minmax(260px, 1fr)); gap: 12px 24px; padding: 12px 0 14px; border-bottom: 1px solid var(--line); }
.settings__group { display: flex; flex-direction: column; gap: 6px; }
.settings__label-sm, .settings__section legend { font-size: 10px; font-weight: 600; letter-spacing: 0.06em; text-transform: uppercase; color: var(--ink-subtle); }
.settings__chips { display: flex; flex-wrap: wrap; gap: 6px; }
.settings__chip { height: 30px; padding: 0 12px; border: 1px solid var(--chip); border-radius: 4px; background: transparent;
  color: var(--ink-muted); font: 700 11px/1 var(--font); letter-spacing: 0.05em; text-transform: uppercase; cursor: pointer; }
.settings__chip:hover { color: var(--ink); border-color: #ffffff80; }
.settings__chip[aria-pressed='true'] { background: #fff; border-color: #fff; color: #111; }
.settings__presetrow { display: flex; align-items: center; gap: 10px; padding: 12px 0; border-bottom: 1px solid var(--line); }
.settings__custom { font-size: 11px; color: #ffb020; }
.settings__body { display: grid; grid-template-columns: repeat(auto-fit, minmax(300px, 1fr)); gap: 0 24px; }
.settings__section { margin: 0; padding: 12px 0 0; border: 0; min-width: 0; }
.settings__section legend { padding: 0; margin-bottom: 2px; }
.settings__row { display: flex; align-items: center; justify-content: space-between; gap: 12px; min-height: 34px; cursor: pointer; }
.settings__row.is-disabled { opacity: 0.35; cursor: default; }
.settings__label { display: flex; flex-direction: column; gap: 2px; }
.settings__label small { font-size: 11px; font-weight: 400; color: var(--ink-subtle); }
.settings__row select { min-width: 96px; height: 28px; padding: 0 8px; border: 1px solid var(--chip); border-radius: 4px;
  background: #ffffff0f; color: var(--ink); font: inherit; }
.settings__row select option { background: #16181b; }
.settings__range { display: flex; align-items: center; gap: 8px; }
.settings__range input { width: 120px; accent-color: #fff; }
.settings__range output { width: 40px; text-align: right; font: 500 12px/1 var(--mono); color: var(--ink-muted); }
.settings__switch { appearance: none; position: relative; flex: none; width: 34px; height: 18px; margin: 0; border-radius: 999px;
  background: #ffffff26; cursor: pointer; transition: background 0.15s; }
.settings__switch::after { content: ''; position: absolute; top: 2px; left: 2px; width: 14px; height: 14px; border-radius: 50%;
  background: #ffffff80; transition: transform 0.15s; }
.settings__switch:checked { background: #fff; }
.settings__switch:checked::after { transform: translateX(16px); background: #111; }
.settings__panel :focus-visible { outline: 2px solid #fff; outline-offset: 2px; }
.settings__keysbox { padding-top: 6px; }
.settings__keys { width: 100%; margin-top: 6px; border-collapse: collapse; font-size: 12px; }
.settings__keys th { padding: 4px 0; text-align: left; font-size: 10px; font-weight: 600; letter-spacing: 0.06em; text-transform: uppercase; color: var(--ink-subtle); }
.settings__keys td { padding: 4px 12px 4px 0; border-top: 1px solid var(--line); }
.settings__keys td:not(:first-child) { color: var(--ink-muted); font-family: var(--mono); font-size: 11px; }
.settings__footer { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 10px 16px; border-top: 1px solid var(--line); }
.settings__note { font-size: 11px; color: var(--ink-subtle); }
/* Touchscherm: grotere vingerdoelen in het menu. */
@media (pointer: coarse) {
  .toolbar { gap: 10px; }
  .settings-button { height: 40px; min-width: 44px; border-radius: 12px; }
  .settings-button.icon { width: 44px; font-size: 19px; }
  .settings__chip { height: 38px; padding: 0 14px; }
  .settings__tab { height: 44px; }
  .settings__row { min-height: 44px; }
  .settings__row select { height: 36px; }
  .settings__range input { width: 140px; }
  .settings__close { width: 40px; height: 40px; }
}
/* Kleine of lage schermen (telefoon, liggend): menu over het hele scherm. */
@media (max-width: 600px), (max-height: 500px) {
  .settings { padding: 0; }
  .settings__panel { width: 100%; max-height: 100%; height: 100%; border-radius: 0;
    padding: env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left); box-sizing: border-box; }
  .settings__session, .settings__body { grid-template-columns: repeat(auto-fit, minmax(240px, 1fr)); }
  .settings__note { display: none; }
  .settings__scroll { min-height: 0; }
}
.fps-counter { position: fixed; z-index: 5; top: max(12px, env(safe-area-inset-top)); left: 50%; transform: translateX(-50%);
  text-align: center; white-space: nowrap; padding: 4px 8px; border-radius: 6px; background: var(--glass); font: 600 12px/1.4 var(--mono); pointer-events: none; user-select: none; }
/* Smal venster: middenboven botst met het rondetijd-paneel linksboven, dan onderaan in het midden. */
@media (max-width: 860px) { .fps-counter { top: auto; bottom: max(12px, env(safe-area-inset-bottom)); } }
.fps-counter[data-level='good'] { color: #7cfc8a; }
.fps-counter[data-level='ok'] { color: #ffd166; }
.fps-counter[data-level='bad'] { color: #ff6b6b; }
.fps-counter__res { color: rgb(255 255 255 / 75%); font-weight: 400; }
.fps-counter__load { color: rgb(255 255 255 / 90%); font-weight: 400; }
`;

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text = '') => {
  const e = document.createElement(tag);
  if (className) e.className = className;
  if (text) e.textContent = text;
  return e;
};

/**
 * Menu (Esc of de knop rechtsboven) met tabbladen: Spel (circuit, dag/nacht, rijhulp), Kwaliteit
 * (presets, resolutie, schaduw), Licht, Lucht, Stijl (kleur en sfeer) en Besturing. Alles wordt live
 * toegepast via `onChange`. Ook de stijl van de FPS-teller staat hier.
 */
export class SettingsMenu {
  private readonly style: HTMLStyleElement;
  private readonly button: HTMLButtonElement;
  /** Balk rechtsboven (volledig scherm, Menu); de touchbediening zet er haar knoppen vooraan in. */
  readonly toolbar: HTMLDivElement;
  private readonly overlay: HTMLDivElement;
  private readonly presetButtons = new Map<PresetName, HTMLButtonElement>();
  private presetLabel: HTMLSpanElement | null = null;
  private readonly tabButtons: HTMLButtonElement[] = [];
  private readonly pages: HTMLElement[] = [];
  private tab = 0;
  private readonly syncers: (() => void)[] = [];
  private readonly listeners = new AbortController();

  constructor(
    parent: HTMLElement,
    private readonly values: GraphicsSettings,
    private readonly onChange: (v: GraphicsSettings, key: Key | 'preset') => void,
    session?: SessionOptions,
  ) {
    const { signal } = this.listeners;
    this.style = el('style');
    this.style.textContent = CSS;
    document.head.appendChild(this.style);
    parent.classList.add('ot-ui');

    this.button = el('button', 'settings-button', 'Menu');
    this.button.type = 'button';
    this.button.setAttribute('aria-haspopup', 'dialog');
    this.button.addEventListener('click', () => this.toggle(), { signal });

    // Knoppenbalk rechtsboven: [extra knoppen (touch)] [volledig scherm] [Menu]
    this.toolbar = el('div', 'toolbar');
    const fs = el('button', 'settings-button icon');
    fs.type = 'button';
    fs.hidden = !fullscreen.supported;
    const syncFs = () => {
      fs.textContent = fullscreen.active ? '✕' : '⛶';
      fs.setAttribute('aria-label', fullscreen.active ? 'Volledig scherm verlaten' : 'Volledig scherm');
      fs.title = fs.getAttribute('aria-label')!;
    };
    syncFs();
    fs.addEventListener('click', () => {
      void fullscreen.toggle();
      fs.blur();
    }, { signal });
    fullscreen.onChange(syncFs, signal);
    this.toolbar.append(fs, this.button);

    this.overlay = el('div', 'settings');
    this.overlay.hidden = true;
    this.overlay.addEventListener('pointerdown', (e) => e.target === this.overlay && this.close(), { signal });

    const panel = el('div', 'settings__panel');
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-modal', 'true');
    panel.setAttribute('aria-labelledby', 'settings-title');
    this.overlay.appendChild(panel);

    // ---- Kop ----
    const header = el('div', 'settings__header');
    const title = el('h2', '', 'Menu');
    title.id = 'settings-title';
    const close = el('button', 'settings__close', '✕');
    close.type = 'button';
    close.setAttribute('aria-label', 'Sluiten');
    close.addEventListener('click', () => this.close(), { signal });
    header.append(title, close);
    panel.appendChild(header);

    // ---- Tabbladen (submenu's) ----
    const tabBar = el('div', 'settings__tabs');
    tabBar.setAttribute('role', 'tablist');
    tabBar.addEventListener('keydown', (e) => {
      const d = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
      if (!d) return;
      e.preventDefault();
      this.showTab((this.tab + d + TABS.length) % TABS.length, true);
    }, { signal });
    panel.appendChild(tabBar);

    const scroll = el('div', 'settings__scroll');
    panel.appendChild(scroll);

    TABS.forEach((tab, i) => {
      const b = el('button', 'settings__tab', tab.title);
      b.type = 'button';
      b.id = `settings-tab-${tab.id}`;
      b.setAttribute('role', 'tab');
      b.setAttribute('aria-controls', `settings-page-${tab.id}`);
      b.addEventListener('click', () => this.showTab(i), { signal });
      tabBar.appendChild(b);
      this.tabButtons.push(b);

      const page = el('div', 'settings__page');
      page.id = `settings-page-${tab.id}`;
      page.setAttribute('role', 'tabpanel');
      page.setAttribute('aria-labelledby', b.id);
      if (tab.intro) page.appendChild(el('p', 'settings__intro', tab.intro));
      if (tab.sections.some((s) => s.controls.some((c) => c.nightKey))) {
        const mode = el('p', 'settings__mode');
        this.syncers.push(() => (mode.textContent = this.values.night ? 'Je past nu de NACHT aan · wissel bij Spel → Tijd' : 'Je past nu de DAG aan · wissel bij Spel → Tijd'));
        page.appendChild(mode);
      }
      if (tab.session) page.appendChild(this.sessionRow(session));
      if (tab.presets) page.appendChild(this.presetRow());
      if (tab.sections.length) {
        const body = el('div', 'settings__body');
        for (const section of tab.sections) {
          const set = el('fieldset', 'settings__section');
          set.appendChild(el('legend', '', section.title));
          for (const c of section.controls) set.appendChild(this.buildControl(c));
          body.appendChild(set);
        }
        page.appendChild(body);
      }
      if (tab.keys) page.appendChild(controlsSection());
      scroll.appendChild(page);
      this.pages.push(page);
    });

    // ---- Voet: standaardwaarden van dit tabblad ----
    const footer = el('div', 'settings__footer');
    const reset = this.chip('Standaard', () => this.resetTab());
    reset.title = 'Zet de instellingen van dit tabblad terug';
    footer.append(el('span', 'settings__note', 'Esc = sluiten · ← → = tabblad · het spel staat stil zolang het menu open is'), reset);
    panel.appendChild(footer);
    this.showTab(0);

    window.addEventListener(
      'keydown',
      (e) => {
        if (e.code !== 'Escape' || e.repeat) return;
        e.preventDefault();
        this.toggle();
      },
      { signal },
    );

    parent.append(this.toolbar, this.overlay);
    this.sync();
  }

  get isOpen() {
    return !this.overlay.hidden;
  }

  toggle() {
    if (this.isOpen) this.close();
    else this.open();
  }

  open() {
    this.sync();
    this.overlay.hidden = false;
    this.button.setAttribute('aria-expanded', 'true');
    this.tabButtons[this.tab]?.focus();
  }

  close() {
    this.overlay.hidden = true;
    this.button.setAttribute('aria-expanded', 'false');
    this.button.blur(); // anders vangt de knop de spatiebalk (handrem) af
  }

  /** Waarden van buitenaf gewijzigd (bv. F voor de FPS-teller): bedieningselementen bijwerken. */
  sync() {
    for (const s of this.syncers) s();
    const active = matchPreset(this.values);
    for (const [name, b] of this.presetButtons) b.setAttribute('aria-pressed', String(name === active));
    if (this.presetLabel) this.presetLabel.textContent = active ? '' : 'Aangepast';
  }

  private showTab(i: number, focus = false) {
    this.tab = i;
    this.tabButtons.forEach((b, k) => {
      b.setAttribute('aria-selected', String(k === i));
      b.tabIndex = k === i ? 0 : -1;
    });
    this.pages.forEach((p, k) => (p.hidden = k !== i));
    this.pages[i].parentElement!.scrollTop = 0;
    if (focus) this.tabButtons[i].focus();
  }

  /**
   * Standaardwaarden voor het huidige tabblad. Bij dag/nacht-instellingen alleen die van de huidige
   * tijd; dag/nacht zelf en het circuit zijn sessiekeuzes en blijven staan.
   */
  private resetTab() {
    const tab = TABS[this.tab];
    const keys = new Set<Key>();
    for (const s of tab.sections) for (const c of s.controls) keys.add(c.nightKey && this.values.night ? c.nightKey : c.key);
    if (tab.presets) for (const k of Object.keys(PRESETS.hoog) as Key[]) keys.add(k);
    keys.delete('night');
    const v = this.values as unknown as Record<Key, unknown>;
    for (const k of keys) v[k] = DEFAULT_GRAPHICS[k];
    this.sync();
    this.onChange(this.values, 'preset');
  }

  /** Circuit, dag/nacht en trillen (tabblad Spel). */
  private sessionRow(session?: SessionOptions) {
    const row = el('div', 'settings__session');
    if (session) {
      row.appendChild(
        this.chipGroup(
          'Circuit',
          session.circuits.map((c) => ({ label: c.name, active: () => c.id === session.current, pick: () => c.id !== session.current && session.onCircuit(c.id) })),
        ),
      );
    }
    row.appendChild(
      this.chipGroup(
        'Tijd · laadt opnieuw',
        [false, true].map((night) => ({ label: night ? 'Nacht' : 'Dag', active: () => this.values.night === night, pick: () => this.values.night !== night && this.set('night', night) })),
      ),
    );
    const vib = session?.vibration;
    if (vib) {
      row.appendChild(
        this.chipGroup(
          'Trillen',
          vib.levels.map((l) => ({ label: l.label, active: () => vib.get() === l.value, pick: () => (vib.set(l.value), this.sync()) })),
        ),
      );
    }
    return row;
  }

  /** Kwaliteitspresets (tabblad Kwaliteit). */
  private presetRow() {
    const row = el('div', 'settings__presetrow');
    row.appendChild(el('span', 'settings__label-sm', 'Preset'));
    const chips = el('div', 'settings__chips');
    for (const name of Object.keys(PRESETS) as PresetName[]) {
      const b = this.chip(PRESET_LABELS[name], () => this.applyPreset(name));
      this.presetButtons.set(name, b);
      chips.appendChild(b);
    }
    this.presetLabel = el('span', 'settings__custom');
    row.append(chips, this.presetLabel);
    return row;
  }

  dispose() {
    this.listeners.abort();
    this.toolbar.remove();
    this.overlay.remove();
    this.style.remove();
  }

  private applyPreset(name: PresetName) {
    Object.assign(this.values, PRESETS[name]);
    this.sync();
    this.onChange(this.values, 'preset');
  }

  private set(key: Key, value: number | boolean) {
    (this.values as unknown as Record<Key, number | boolean>)[key] = value;
    this.sync();
    this.onChange(this.values, key);
  }

  private chip(label: string, onClick: () => void) {
    const b = el('button', 'settings__chip', label);
    b.type = 'button';
    b.addEventListener('click', onClick, { signal: this.listeners.signal });
    return b;
  }

  /** Label met een rij chips waarvan er één actief is. */
  private chipGroup(label: string, items: { label: string; active: () => boolean; pick: () => void }[]) {
    const group = el('div', 'settings__group');
    const row = el('div', 'settings__chips');
    row.setAttribute('role', 'group');
    row.setAttribute('aria-label', label);
    for (const it of items) {
      const b = this.chip(it.label, it.pick);
      this.syncers.push(() => b.setAttribute('aria-pressed', String(it.active())));
      row.appendChild(b);
    }
    group.append(el('span', 'settings__label-sm', label), row);
    return group;
  }

  private buildControl(c: Control): HTMLElement {
    const { signal } = this.listeners;
    const row = el('label', `settings__row settings__row--${c.kind}`);
    const text = el('span', 'settings__label', c.label);
    if (c.hint) text.appendChild(el('small', '', c.hint));
    row.appendChild(text);
    const key = () => (c.nightKey && this.values.night ? c.nightKey : c.key);
    const get = () => this.values[key()];
    const reqs = ([] as Requires[]).concat(c.requires ?? []);
    const disabled = () =>
      reqs.some((r) => {
        const not = r.startsWith('!');
        const on = !!this.values[(not ? r.slice(1) : r) as Key];
        return not ? on : !on;
      });
    const syncDisabled = (input: HTMLInputElement | HTMLSelectElement) => {
      input.disabled = disabled();
      row.classList.toggle('is-disabled', input.disabled);
    };

    if (c.kind === 'toggle') {
      const input = el('input', 'settings__switch');
      input.type = 'checkbox';
      input.addEventListener('change', () => this.set(key(), input.checked), { signal });
      row.appendChild(input);
      this.syncers.push(() => {
        input.checked = Boolean(get());
        syncDisabled(input);
      });
    } else if (c.kind === 'select') {
      const select = el('select');
      for (const o of c.options) {
        const opt = el('option', '', o.label);
        opt.value = String(o.value);
        select.appendChild(opt);
      }
      select.addEventListener('change', () => this.set(key(), Number(select.value)), { signal });
      row.appendChild(select);
      this.syncers.push(() => {
        const v = Number(get());
        // Waarde die niet in de lijst staat (bv. oude opslag): dichtstbijzijnde optie tonen.
        const best = c.options.reduce((a, o) => (Math.abs(o.value - v) < Math.abs(a.value - v) ? o : a));
        select.value = String(best.value);
        syncDisabled(select);
      });
    } else {
      const wrap = el('span', 'settings__range');
      const input = el('input');
      input.type = 'range';
      input.min = String(c.min);
      input.max = String(c.max);
      input.step = String(c.step);
      const out = el('output');
      input.addEventListener('input', () => this.set(key(), Number(input.value)), { signal });
      wrap.append(input, out);
      row.appendChild(wrap);
      this.syncers.push(() => {
        const v = Number(get());
        input.value = String(v);
        out.textContent = c.format(v);
        syncDisabled(input);
      });
    }
    return row;
  }
}

/** Overzicht van de bediening (alleen-lezen), uit CONTROLS in input.ts. */
function controlsSection() {
  const box = el('div', 'settings__keysbox');
  const table = el('table', 'settings__keys');
  const row = (cells: string[], tag: 'th' | 'td') => {
    const tr = el('tr');
    for (const c of cells) tr.appendChild(el(tag, '', c));
    return tr;
  };
  table.appendChild(row(['Actie', 'Toetsenbord', 'Controller'], 'th'));
  for (const c of CONTROLS) table.appendChild(row([c.label, c.keys, c.pad], 'td'));
  box.appendChild(table);
  const touch = el('table', 'settings__keys');
  touch.appendChild(row(['Actie', 'Touchscreen'], 'th'));
  for (const [label, how] of TOUCH_CONTROLS) touch.appendChild(row([label, how], 'td'));
  box.appendChild(touch);
  return box;
}
