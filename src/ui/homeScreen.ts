import { cleanLobbyCode, newLobbyCode, type Multiplayer } from '../net/multiplayer';
import { MULTIPLAYER } from '../config';
import { canInstall, installApp, onInstallChange } from './install';
import { esc, icon } from './html';

/**
 * Homescherm. Verschijnt vóór er iets geladen is (circuit en auto laden pas na de keuze), en tijdens
 * het rijden weer via de ⌂-knop (dan over het stilstaande spel heen):
 *  - home: Practice (alleen rijden) of Multiplayer, dag of nacht, en het volledige instellingenmenu;
 *  - multiplayer: je naam, een nieuwe lobby maken of meedoen met een code;
 *  - lobby: de code en een link om te delen, wie erin zit, en Rijden.
 * Met een link als ?lobby=ABCDE opent hij meteen op "meedoen" met die code ingevuld. Tijdens het rijden
 * brengt de ⌂-knop rechtsboven je hier terug (in een lobby: naar het lobbyscherm). Zelfde stijl als
 * de rest van de HUD: donker glas, wit, system-ui.
 */
const CSS = `
.home { position: fixed; inset: 0; z-index: 6; display: grid; place-items: center; padding: 24px; box-sizing: border-box;
  background: radial-gradient(120% 90% at 50% 100%, #000000c8, #00000080 60%, #00000040); backdrop-filter: blur(3px);
  color: #fff; font: 500 14px/1.35 system-ui, sans-serif; overflow-y: auto; }
.home[hidden] { display: none; }
.home.intro { background: radial-gradient(120% 80% at 50% 0%, #2a1416, #111214 55%, #0b0b0c); backdrop-filter: none; }
.home__seg { display: inline-flex; padding: 3px; border-radius: 12px; background: #000000a0; border: 1px solid #ffffff1f; }
.home__seg button { cursor: pointer; height: 34px; min-width: 92px; padding: 0 16px; border: 0; border-radius: 9px; background: transparent; color: #ffffffa6;
  font: 700 12px/1 system-ui, sans-serif; letter-spacing: 0.08em; text-transform: uppercase; }
.home__seg button[aria-pressed='true'] { background: #fff; color: #111; }
.home__seg button:focus-visible { outline: 2px solid #fff; outline-offset: 2px; }
.home__note { text-align: center; font-size: 12px; opacity: 0.6; }
.home__note:empty { display: none; }
.home__panel { width: min(560px, 100%); display: flex; flex-direction: column; gap: 18px; }
.home__brand { text-align: center; }
.home__logo { margin: 0; font-size: clamp(40px, 9vw, 72px); font-weight: 900; font-style: italic; letter-spacing: 0.04em; line-height: 1; }
.home__logo span { color: #ff3b30; }
.home__sub { margin-top: 8px; font-size: 12px; font-weight: 600; letter-spacing: 0.16em; text-transform: uppercase; opacity: 0.65; }
.home__modes { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
@media (max-width: 520px) { .home__modes { grid-template-columns: 1fr; } }
.home__mode { cursor: pointer; text-align: left; display: flex; flex-direction: column; gap: 8px; min-height: 150px; padding: 18px;
  border: 1px solid #ffffff26; border-radius: 14px; background: #000000a0; color: #fff; font: inherit;
  transition: border-color 0.15s, background 0.15s, transform 0.15s; }
.home__mode:hover:not(:disabled), .home__mode:focus-visible { border-color: #ffffffb3; background: #000000c8; transform: translateY(-2px); outline: none; }
.home__mode:disabled { cursor: not-allowed; opacity: 0.45; }
.home__mode-title { font-size: 22px; font-weight: 800; font-style: italic; letter-spacing: 0.03em; text-transform: uppercase; }
.home__mode-title::after { content: ''; display: block; width: 28px; height: 3px; margin-top: 8px; border-radius: 2px; background: #ff3b30; }
.home__mode-text { font-size: 13px; opacity: 0.75; }
.home__card { display: flex; flex-direction: column; gap: 14px; padding: 18px; border-radius: 14px; background: #000000a0; border: 1px solid #ffffff1f; }
.home__head { display: flex; align-items: center; gap: 12px; }
.home__title { margin: 0; font-size: 22px; font-weight: 800; font-style: italic; letter-spacing: 0.03em; text-transform: uppercase; }
.home__label { font-size: 11px; font-weight: 700; letter-spacing: 0.08em; text-transform: uppercase; opacity: 0.6; }
.home__field { display: flex; flex-direction: column; gap: 6px; }
.home__row { display: flex; gap: 8px; }
.home__input { flex: 1; min-width: 0; height: 42px; padding: 0 12px; border: 1px solid #ffffff33; border-radius: 10px; background: #ffffff12;
  color: #fff; font: 600 15px system-ui, sans-serif; outline: none; }
.home__input:focus { border-color: #ffffffb3; }
.home__field > .home__input { flex: none; }
.home__input.code { font: 700 18px ui-monospace, Consolas, monospace; letter-spacing: 0.2em; text-transform: uppercase; }
.home__btn { cursor: pointer; height: 42px; padding: 0 18px; border: 1px solid #ffffff33; border-radius: 10px; background: #ffffff14; color: #fff;
  font: 700 12px/1 system-ui, sans-serif; letter-spacing: 0.08em; text-transform: uppercase; white-space: nowrap; }
.home__btn:hover:not(:disabled), .home__btn:focus-visible { background: #ffffff2e; border-color: #ffffffb3; outline: none; }
.home__btn:disabled { cursor: not-allowed; opacity: 0.4; }
.home__btn.primary { background: #ff3b30; border-color: #ff3b30; }
.home__btn.primary:hover:not(:disabled), .home__btn.primary:focus-visible { background: #ff5a50; border-color: #fff; }
.home__btn.back { height: 34px; padding: 0 12px; }
.home__btn.wide { width: 100%; height: 48px; font-size: 13px; }
.home__or { display: flex; align-items: center; gap: 10px; font-size: 11px; font-weight: 700; letter-spacing: 0.08em; text-transform: uppercase; opacity: 0.45; }
.home__or::before, .home__or::after { content: ''; flex: 1; height: 1px; background: #ffffff40; }
.home__code { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 12px 14px; border-radius: 10px; background: #ffffff0f; }
.home__code b { font: 800 30px/1 ui-monospace, Consolas, monospace; letter-spacing: 0.18em; }
.home__status { display: flex; align-items: center; gap: 8px; font-size: 12px; font-weight: 600; }
.home__dot { width: 8px; height: 8px; border-radius: 50%; background: #ffd60a; }
.home__status.online .home__dot { background: #3ddc84; }
.home__status.error .home__dot { background: #ff3b30; }
.home__players { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 6px; }
.home__player { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 9px 12px; border-radius: 8px; background: #ffffff0f; font-weight: 600; }
.home__player small { font-size: 11px; font-weight: 600; opacity: 0.55; }
.home__player.me { border-left: 3px solid #ff3b30; }
.home__error { color: #ff6b6b; font-size: 13px; font-weight: 600; }
.home__error:empty { display: none; }
.home__hint { font-size: 12px; opacity: 0.6; }
.home__foot { display: flex; flex-wrap: wrap; justify-content: center; align-items: center; gap: 10px; }
/* Liggende telefoon: alles compacter, en scrollen in plaats van afsnijden als het niet past. */
@media (max-height: 500px) {
  .home { padding: max(10px, env(safe-area-inset-top)) max(14px, env(safe-area-inset-right)) 10px max(14px, env(safe-area-inset-left)); place-items: safe center; }
  .home__panel { width: min(640px, 100%); gap: 10px; }
  .home__logo { font-size: 38px; }
  .home__sub { margin-top: 4px; font-size: 11px; }
  .home__mode { min-height: 0; padding: 12px 14px; gap: 6px; }
  .home__mode-title { font-size: 18px; }
  .home__mode-title::after { margin-top: 6px; }
  .home__mode-text { font-size: 12px; }
  .home__card { padding: 12px 14px; gap: 10px; }
  .home__title { font-size: 18px; }
  .home__code { padding: 8px 12px; }
  .home__code b { font-size: 22px; }
  .home__players { display: grid; grid-template-columns: 1fr 1fr; }
  .home__player { padding: 6px 10px; }
  .home__btn, .home__input { height: 38px; }
  .home__btn.wide { height: 42px; }
  .home__seg button { height: 30px; }
}
.home-chip { cursor: pointer; height: 31px; padding: 0 12px; border: 0; border-radius: 10px; background: #000000a0; color: #fff;
  font: 700 11px/1 system-ui, sans-serif; letter-spacing: 0.06em; text-transform: uppercase; display: inline-flex; align-items: center; gap: 6px; }
.home-chip:hover { background: #000000c8; }
.home-chip[hidden] { display: none; }
.home-chip .home__dot { background: #3ddc84; }
`;

type Screen = 'home' | 'multiplayer' | 'lobby';

export interface HomeOptions {
  circuitName: string;
  /** null = geen server ingesteld: multiplayer uit. */
  net: Multiplayer | null;
  /** Hier komen de ⌂-knop en de lobby-chip in (de toolbar rechtsboven). */
  toolbar: HTMLElement;
  openSettings(): void;
  /** Dag of nacht (de lucht wordt bij het laden gekozen). */
  getNight(): boolean;
  setNight(night: boolean): void;
  /** Practice of "Rijden" gekozen. */
  onStart(): void;
  /** Wat er bij het rijden nog anders wordt (bv. dag/nacht: opnieuw laden); leeg = niets. */
  pendingNote?(): string;
}

const phaseNote = (phase: string | undefined) =>
  phase === 'qualifying' ? ' <b>De kwalificatie loopt nu.</b>' : phase === 'race' ? ' <b>Er wordt nu geracet.</b>' : '';

export class HomeScreen {
  private readonly root: HTMLDivElement;
  private readonly style: HTMLStyleElement;
  private readonly homeButton: HTMLButtonElement;
  private readonly chip: HTMLButtonElement;
  private readonly listeners = new AbortController();
  private screen: Screen = 'home';
  private copied = 0;

  private readonly offInstall: () => void;

  constructor(
    parent: HTMLElement,
    private readonly opts: HomeOptions,
  ) {
    this.style = document.createElement('style');
    this.style.textContent = CSS;
    document.head.appendChild(this.style);
    this.offInstall = onInstallChange(() => this.syncSettings());
    this.root = document.createElement('div');
    this.root.className = 'home intro';
    this.root.setAttribute('role', 'dialog');
    this.root.setAttribute('aria-label', 'Overtake');
    parent.appendChild(this.root);

    // Tijdens het rijden: ⌂ terug naar het homescherm, en in een lobby een chip met code en aantal spelers.
    this.chip = document.createElement('button');
    this.chip.type = 'button';
    this.chip.className = 'home-chip';
    this.chip.hidden = true;
    this.chip.addEventListener('click', () => this.open('lobby'), { signal: this.listeners.signal });
    this.homeButton = document.createElement('button');
    this.homeButton.type = 'button';
    this.homeButton.className = 'settings-button icon';
    this.homeButton.innerHTML = icon('home');
    this.homeButton.title = 'Homescherm';
    this.homeButton.setAttribute('aria-label', 'Homescherm');
    this.homeButton.addEventListener('click', () => this.open(opts.net?.lobby ? 'lobby' : 'home'), { signal: this.listeners.signal });
    opts.toolbar.prepend(this.chip, this.homeButton);

    if (opts.net) opts.net.onChange = () => this.refresh();

    // Link met ?lobby=CODE: meteen naar "meedoen" met die code.
    const linked = cleanLobbyCode(new URLSearchParams(location.search).get('lobby') ?? '');
    this.open(linked && opts.net ? 'multiplayer' : 'home', linked ?? undefined);
  }

  /** Het spel is geladen: vanaf nu over het (stilstaande) spel heen in plaats van een eigen achtergrond. */
  setInGame() {
    this.root.classList.remove('intro');
    this.refreshChip();
  }

  /** Instellingen elders gewijzigd (menu): het homescherm opnieuw opbouwen (dag/nacht-knop). */
  syncSettings() {
    if (this.isOpen && this.screen === 'home') this.render(undefined, false);
  }

  get isOpen() {
    return !this.root.hidden;
  }

  open(screen: Screen = 'home', code?: string) {
    this.screen = screen;
    this.root.hidden = false;
    this.render(code);
  }

  close() {
    this.root.hidden = true;
    this.refreshChip();
  }

  dispose() {
    this.offInstall();
    this.listeners.abort();
    if (this.opts.net) this.opts.net.onChange = null;
    this.root.remove();
    this.chip.remove();
    this.homeButton.remove();
    this.style.remove();
  }

  // ---------------------------------------------------------------------------------------------

  /** Na een wijziging in de verbinding: lobbyscherm en chip bijwerken (zonder het invoerveld te storen). */
  private refresh() {
    if (this.isOpen && this.screen === 'lobby') this.render(undefined, false);
    else if (this.isOpen && this.screen === 'multiplayer') this.showError(this.opts.net?.error ?? '');
    this.refreshChip();
  }

  private refreshChip() {
    const net = this.opts.net;
    const inLobby = !!net?.lobby && !this.isOpen && !this.root.classList.contains('intro');
    this.chip.hidden = !inLobby;
    if (inLobby) {
      const n = net!.online ? [...net!.others()].length + 1 : 0;
      this.chip.innerHTML = `<span class="home__dot"></span>${net!.lobby} · ${net!.online ? `${n} ${n === 1 ? 'speler' : 'spelers'}` : 'verbinden…'}`;
    }
  }

  private render(code?: string, focus = true) {
    this.root.replaceChildren(this.screen === 'home' ? this.homeView() : this.screen === 'multiplayer' ? this.multiplayerView(code) : this.lobbyView());
    this.refreshChip();
    // Focus op de eerste knop/veld: werkt met toetsenbord en voorkomt dat Spatie/Enter de auto bestuurt.
    if (focus) queueMicrotask(() => this.root.querySelector<HTMLElement>('[data-focus]')?.focus());
  }

  private homeView() {
    const net = this.opts.net;
    const panel = div('home__panel');
    panel.innerHTML = `
      <div class="home__brand"><h1 class="home__logo">OVER<span>TAKE</span></h1><div class="home__sub">${esc(this.opts.circuitName)}</div></div>
      <div class="home__modes">
        <button type="button" class="home__mode" data-mode="practice" data-focus>
          <span class="home__mode-title">Practice</span>
          <span class="home__mode-text">Alleen rijden: rondetijden, sectoren en je ghost van je beste ronde.</span>
        </button>
        <button type="button" class="home__mode" data-mode="multiplayer" ${net ? '' : 'disabled'}>
          <span class="home__mode-title">Multiplayer</span>
          <span class="home__mode-text">${net ? 'Samen rijden in een lobby: maak er een en deel de link, of doe mee met een code.' : 'Niet beschikbaar: er is geen lobbyserver ingesteld.'}</span>
        </button>
      </div>
      <div class="home__foot">
        <div class="home__seg" role="group" aria-label="Tijd van de dag">
          <button type="button" data-night="0">Dag</button><button type="button" data-night="1">Nacht</button>
        </div>
        <button type="button" class="home__btn" data-act="settings">Instellingen</button>
        ${canInstall() ? '<button type="button" class="home__btn primary" data-act="install">App installeren</button>' : ''}
      </div>
      <div class="home__note" data-note></div>`;
    const syncNight = () => {
      for (const b of panel.querySelectorAll<HTMLButtonElement>('[data-night]')) b.setAttribute('aria-pressed', String((b.dataset.night === '1') === this.opts.getNight()));
      panel.querySelector('[data-note]')!.textContent = this.opts.pendingNote?.() ?? '';
    };
    for (const b of panel.querySelectorAll<HTMLButtonElement>('[data-night]')) {
      b.addEventListener('click', () => {
        this.opts.setNight(b.dataset.night === '1');
        syncNight();
      });
    }
    syncNight();
    on(panel, '[data-mode="practice"]', () => {
      if (net?.lobby) {
        net.leave();
        this.setLobbyInUrl(null);
      }
      this.opts.onStart();
    });
    on(panel, '[data-mode="multiplayer"]', () => this.open(net?.lobby ? 'lobby' : 'multiplayer'));
    on(panel, '[data-act="settings"]', () => this.opts.openSettings());
    on(panel, '[data-act="install"]', () => void installApp());
    return panel;
  }

  private multiplayerView(code = '') {
    const net = this.opts.net!;
    const panel = div('home__panel');
    panel.innerHTML = `
      <div class="home__card">
        <div class="home__head"><button type="button" class="home__btn back" data-act="back">${icon('arrow-left')} Terug</button><h2 class="home__title">Multiplayer</h2></div>
        <label class="home__field"><span class="home__label">Jouw naam</span>
          <input class="home__input" data-name maxlength="20" placeholder="Naam" autocomplete="nickname" value="${esc(net.name)}" ${code ? '' : 'data-focus'}></label>
        <button type="button" class="home__btn primary wide" data-act="create">Nieuwe lobby maken</button>
        <div class="home__or">of meedoen</div>
        <div class="home__field"><span class="home__label">Lobbycode</span>
          <div class="home__row"><input class="home__input code" data-code maxlength="8" placeholder="ABCDE" autocomplete="off" spellcheck="false" value="${esc(code)}">
          <button type="button" class="home__btn" data-act="join" ${code ? 'data-focus' : ''}>Meedoen</button></div></div>
        <div class="home__error" data-error></div>
        <div class="home__hint">Iedereen start in een eigen startvak en je kunt elkaar raken. Max. ${MULTIPLAYER.maxPlayers} per lobby (een volle grid).</div>
      </div>`;
    const nameInput = panel.querySelector<HTMLInputElement>('[data-name]')!;
    const codeInput = panel.querySelector<HTMLInputElement>('[data-code]')!;
    const go = (lobby: string | null) => {
      const name = nameInput.value.trim();
      if (!name) {
        this.showError('Vul eerst je naam in.');
        nameInput.focus();
        return;
      }
      if (!lobby) {
        this.showError('Een lobbycode heeft 4 tot 8 letters of cijfers.');
        codeInput.focus();
        return;
      }
      net.setName(name);
      net.join(lobby);
      this.setLobbyInUrl(lobby);
      this.open('lobby');
    };
    on(panel, '[data-act="back"]', () => this.open('home'));
    on(panel, '[data-act="create"]', () => go(newLobbyCode()));
    on(panel, '[data-act="join"]', () => go(cleanLobbyCode(codeInput.value)));
    codeInput.addEventListener('keydown', (e) => e.key === 'Enter' && go(cleanLobbyCode(codeInput.value)));
    nameInput.addEventListener('keydown', (e) => e.key === 'Enter' && (codeInput.value ? go(cleanLobbyCode(codeInput.value)) : codeInput.focus()));
    return panel;
  }

  private lobbyView() {
    const net = this.opts.net!;
    const panel = div('home__panel');
    const status = net.status === 'online' ? 'Verbonden' : net.status === 'error' ? net.error || 'Fout' : 'Verbinden…';
    const others = net.online ? [...net.players.values()] : [];
    const players = [
      `<li class="home__player me">${esc(net.name || 'Jij')} <small>jij${net.isHost ? ' · beheerder' : ''}</small></li>`,
      ...others.map((p) => `<li class="home__player">${esc(p.name)}${p.id === net.session?.host ? ' <small>beheerder</small>' : ''}${p.circuit !== net.circuitId ? ' <small>ander circuit</small>' : ''}</li>`),
    ].join('');
    panel.innerHTML = `
      <div class="home__card">
        <div class="home__head"><h2 class="home__title">Lobby</h2></div>
        <div class="home__code"><b>${esc(net.lobby ?? '')}</b><button type="button" class="home__btn" data-act="copy">${this.copied > performance.now() ? `${icon('check')} Gekopieerd` : 'Link kopiëren'}</button></div>
        <div class="home__status ${net.status}"><span class="home__dot"></span>${esc(status)}</div>
        <div class="home__field"><span class="home__label">Spelers (${net.online ? others.length + 1 : '–'}/${MULTIPLAYER.maxPlayers})</span><ul class="home__players">${players}</ul></div>
        <div class="home__hint">Deel de link of de code: wie meedoet verschijnt op de baan. Eerst rijdt iedereen vrij;
          ${net.isHost ? 'jij bent beheerder: start de kwalificatie (15 min) met de knop bovenin het beeld' : 'de beheerder start de kwalificatie (15 min)'}, daarna volgt de race vanaf die startvolgorde.${phaseNote(net.session?.phase)}</div>
        <div class="home__row">
          <button type="button" class="home__btn" data-act="leave">Lobby verlaten</button>
          <button type="button" class="home__btn primary wide" data-act="drive" data-focus>Rijden</button>
        </div>
      </div>`;
    on(panel, '[data-act="copy"]', () => {
      const url = new URL(location.href);
      url.searchParams.set('lobby', net.lobby ?? '');
      void navigator.clipboard?.writeText(url.toString()).then(() => {
        this.copied = performance.now() + 2000;
        this.render();
        setTimeout(() => this.isOpen && this.screen === 'lobby' && this.render(), 2100);
      });
    });
    on(panel, '[data-act="leave"]', () => {
      net.leave();
      this.setLobbyInUrl(null);
      this.open('multiplayer');
    });
    on(panel, '[data-act="drive"]', () => this.opts.onStart());
    return panel;
  }

  private showError(text: string) {
    const e = this.root.querySelector('[data-error]');
    if (e) e.textContent = text;
  }

  /** Lobby in de adresbalk: herladen (bv. circuit wisselen) houdt je in de lobby, en de link is deelbaar. */
  private setLobbyInUrl(lobby: string | null) {
    const url = new URL(location.href);
    if (lobby) url.searchParams.set('lobby', lobby);
    else url.searchParams.delete('lobby');
    history.replaceState(null, '', url);
  }
}

function div(className: string) {
  const d = document.createElement('div');
  d.className = className;
  return d;
}

function on(root: HTMLElement, sel: string, fn: () => void) {
  root.querySelector(sel)?.addEventListener('click', fn);
}
