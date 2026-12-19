import { STRIDE } from '../vehicle/ghost';
import { MULTIPLAYER } from '../config';
import { SharedClock } from './predict';

/**
 * Verbinding met de lobbyserver (server/src/index.ts): één WebSocket per lobby. Wie in dezelfde
 * lobby zit, ziet elkaar rijden en kan elkaar raken (elke game rekent zijn eigen kant van de botsing
 * uit, zie physics/remoteBodies.ts); de server rekent niets uit.
 *
 * Versturen: \`sendState\` ~20× per seconde met de stand van de eigen auto (zelfde formaat als een
 * ghost-sample), met de tijd op de serverklok (ping/pong, zie SharedClock). Zo weet de ontvanger
 * precies hoe oud een stand is en kan hij de auto tekenen waar die nu is (RemoteCars, predict.ts).
 */

/** Moet gelijk zijn aan PROTOCOL in de server. */
const PROTOCOL = 2;
/** 8 (tijd, f64) + 4 (rem, f32) + STRIDE × 4. */
const STATE_BYTES = 8 + 4 + STRIDE * 4;
/** Hoeveel standen per speler bewaard blijven (ruim een seconde bij 30/s). */
const KEEP = 32;
/** Meer dan dit (bytes) nog niet verstuurd: stand overslaan. Anders loopt een trage verbinding steeds verder achter. */
const MAX_BACKLOG = 4 * STATE_BYTES;
/** Klokken gelijkzetten: eerst een paar keer snel, daarna rustig (ms). */
const PING_FAST = 250;
const PING_SLOW = 2000;

export type NetStatus = 'off' | 'connecting' | 'online' | 'error';

export type SessionPhase = 'free' | 'qualifying' | 'results' | 'race' | 'finished';

/** Sessie zoals de server hem bijhoudt (server/src/index.ts); tijden in server-ms. */
export interface Session {
  phase: SessionPhase;
  host: number;
  endsAt: number;
  quali: Record<string, { name: string; best: number }>;
  grid: number[];
  laps: number;
  lightsAt: number;
  startAt: number;
  race: Record<string, { name: string; crossings: number; time: number | null }>;
  closesAt: number;
}

export const RACE_LAPS = [1, 3, 5, 10, 15, 20] as const;

export interface NetSample {
  /** Tijd van de stand op de gedeelde klok (s), zie Multiplayer.time. */
  t: number;
  brake: number;
  data: Float32Array;
}

export interface NetPlayer {
  id: number;
  name: string;
  circuit: string;
  samples: NetSample[];
  /** Alleen zolang iemand de serverklok nog niet weet: verschil met zijn eigen klok (s). */
  offset: number | null;
  /** Laatste bericht ontvangen (eigen klok, s). */
  lastSeen: number;
}

const NAME_KEY = 'overtake.name';

function savedName(): string {
  try {
    return localStorage.getItem(NAME_KEY) ?? '';
  } catch {
    return '';
  }
}

/** Willekeurige lobbycode: 5 tekens zonder verwarrende letters (0/O, 1/I). */
export function newLobbyCode() {
  const abc = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  return Array.from(crypto.getRandomValues(new Uint8Array(5)), (b) => abc[b % abc.length]).join('');
}

export function cleanLobbyCode(code: string) {
  const c = code.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8);
  return c.length >= 4 ? c : null;
}

export class Multiplayer {
  status: NetStatus = 'off';
  /** Uitleg bij 'error'. */
  error = '';
  lobby: string | null = null;
  myId = 0;
  name: string;
  readonly players = new Map<number, NetPlayer>();
  /** Sessie (vrij rijden, kwalificatie, race); null = (nog) niet in een lobby. */
  session: Session | null = null;
  /** Na elke wijziging in status of spelerslijst (voor de UI). */
  onChange: (() => void) | null = null;
  /** Na elke wijziging van de sessie (vorige fase erbij). */
  onSession: ((prev: SessionPhase | null) => void) | null = null;
  /** Serverklok − eigen klok (ms); null = nog niet bekend. */
  private clockOffset: number | null = null;
  private readonly clock = new SharedClock();
  private pingTimer = 0;

  private ws: WebSocket | null = null;
  private readonly out = new ArrayBuffer(STATE_BYTES);
  private readonly outView = new DataView(this.out);
  private retry = 0;
  private retryTimer = 0;

  constructor(
    private readonly url: string,
    readonly circuitId: string,
  ) {
    this.name = savedName();
  }

  get online() {
    return this.status === 'online';
  }

  /** Ben ik de lobbybeheerder? */
  get isHost() {
    return this.online && this.session?.host === this.myId;
  }

  /** Tijd op de serverklok (ms). */
  serverNow() {
    return this.clock.at(performance.now()) ?? Date.now() + (this.clockOffset ?? 0);
  }

  /** Gedeelde tijd (s) op eigen moment `local` (ms, zoals performance.now en de tijd van een frame). */
  time(local: number) {
    return (this.clock.at(local) ?? local) / 1000;
  }

  /** Rondreis naar de server (ms), of null. */
  get ping() {
    return this.clock.rtt;
  }

  /** Naam van een speler (ook van mezelf). */
  nameOf(id: number) {
    return id === this.myId ? this.name || 'Speler' : (this.players.get(id)?.name ?? this.session?.race[id]?.name ?? this.session?.quali[id]?.name ?? 'Speler');
  }

  /** Opdracht van de lobbybeheerder aan de server. */
  command(cmd: 'quali' | 'endQuali' | 'race' | 'endRace' | 'free', laps?: number) {
    this.sendJson({ t: 'cmd', cmd, laps });
  }

  /** Geldige kwalificatieronde (s). */
  sendLap(time: number) {
    this.sendJson({ t: 'lap', ms: Math.round(time * 1000) });
  }

  /** Race: zo vaak over de lijn sinds de start; bij de finish ook de racetijd (ms). */
  sendProgress(crossings: number, ms?: number) {
    this.sendJson({ t: 'progress', crossings, ms });
  }

  private sendJson(m: object) {
    if (this.online) this.ws!.send(JSON.stringify(m));
  }

  join(lobby: string) {
    this.leave();
    this.lobby = lobby;
    this.retry = 0;
    this.connect();
  }

  leave() {
    clearTimeout(this.retryTimer);
    clearTimeout(this.pingTimer);
    this.lobby = null;
    const ws = this.ws;
    this.ws = null;
    ws?.close(1000, 'bye');
    this.players.clear();
    this.setSession(null);
    this.setStatus('off');
  }

  setName(name: string) {
    this.name = name.trim().slice(0, 20);
    try {
      localStorage.setItem(NAME_KEY, this.name);
    } catch {
      /* geen opslag: alleen deze sessie */
    }
    if (this.online) this.ws!.send(JSON.stringify({ t: 'name', name: this.name }));
  }

  /** Stand van de eigen auto (STRIDE floats, zie GhostRecorder.snapshot) op eigen moment `local` (ms), en de rem (0..1). */
  sendState(state: Float32Array, brake: number, local: number) {
    if (!this.online || this.ws!.bufferedAmount > MAX_BACKLOG) return;
    const v = this.outView;
    v.setFloat64(0, this.time(local), true);
    v.setFloat32(8, brake, true);
    for (let k = 0; k < STRIDE; k++) v.setFloat32(12 + k * 4, state[k], true);
    this.ws!.send(this.out);
  }

  /** Andere spelers op hetzelfde circuit. */
  *others(): Iterable<NetPlayer> {
    for (const p of this.players.values()) if (p.circuit === this.circuitId) yield p;
  }

  dispose() {
    this.onChange = null;
    this.leave();
  }

  private connect() {
    const lobby = this.lobby!;
    this.setStatus('connecting');
    let ws: WebSocket;
    try {
      ws = new WebSocket(`${this.url.replace(/\/$/, '')}/lobby/${lobby}`);
    } catch {
      this.fail('Kan de server niet bereiken.');
      return;
    }
    ws.binaryType = 'arraybuffer';
    this.ws = ws;
    ws.onopen = () => ws.send(JSON.stringify({ t: 'hello', v: PROTOCOL, name: this.name, circuit: this.circuitId }));
    ws.onmessage = (e) => {
      if (ws !== this.ws) return;
      if (typeof e.data === 'string') this.onText(e.data);
      else this.onState(e.data as ArrayBuffer);
    };
    ws.onclose = () => {
      if (ws !== this.ws) return;
      this.ws = null;
      this.players.clear();
      this.setSession(null);
      if (this.status === 'error' || this.lobby !== lobby) return void this.onChange?.();
      // Verbinding weg (netwerk, server herstart): opnieuw proberen, steeds iets langer wachten.
      if (this.retry < 5) {
        this.setStatus('connecting');
        this.retryTimer = window.setTimeout(() => this.lobby === lobby && this.connect(), 1000 * 2 ** this.retry++);
      } else this.fail('Verbinding met de server verloren.');
    };
  }

  private onText(text: string) {
    let m: { t?: string; id?: number; name?: string; circuit?: string; players?: { id: number; name: string; circuit: string }[]; reason?: string; session?: Session; s?: Session; now?: number; c?: number };
    try {
      m = JSON.parse(text);
    } catch {
      return;
    }
    switch (m.t) {
      case 'welcome':
        this.myId = m.id!;
        this.retry = 0;
        this.players.clear();
        for (const p of m.players ?? []) this.addPlayer(p.id, p.name, p.circuit);
        this.clockOffset = null;
        this.syncClock(m.now);
        this.status = 'online';
        this.clock.reset();
        this.sendPing(0);
        this.setSession(m.session ?? null);
        this.setStatus('online');
        break;
      case 'pong':
        if (typeof m.c === 'number' && typeof m.now === 'number') this.clock.pong(m.c, performance.now(), m.now);
        break;
      case 'session':
        this.syncClock(m.now);
        this.setSession(m.s ?? null);
        this.onChange?.();
        break;
      case 'join':
        this.addPlayer(m.id!, m.name!, m.circuit!);
        this.onChange?.();
        break;
      case 'leave':
        this.players.delete(m.id!);
        this.onChange?.();
        break;
      case 'name': {
        const p = this.players.get(m.id!);
        if (p) p.name = m.name!;
        this.onChange?.();
        break;
      }
      case 'error':
        this.fail(m.reason === 'full' ? `Deze lobby is vol (max. ${MULTIPLAYER.maxPlayers} spelers).` : m.reason === 'version' ? 'De server draait een andere versie van de game.' : 'De server weigert de verbinding.');
        break;
    }
  }

  private onState(buf: ArrayBuffer) {
    if (buf.byteLength !== 4 + STATE_BYTES) return;
    const v = new DataView(buf);
    const p = this.players.get(v.getUint32(0, true));
    if (!p) return;
    const now = performance.now() / 1000;
    const sent = v.getFloat64(4, true);
    const here = this.time(now * 1000);
    let t = sent;
    if (Math.abs(sent - here) > 5) {
      // Geen gedeelde klok (net binnen, of een oude server): de snelste berichten geven het klokverschil.
      const off = here - sent;
      p.offset = p.offset === null || off < p.offset || off - p.offset > 5 ? off : p.offset + (off - p.offset) * 0.02;
      t = sent + p.offset;
    }
    const data = new Float32Array(STRIDE);
    for (let k = 0; k < STRIDE; k++) data[k] = v.getFloat32(16 + k * 4, true);
    // Op volgorde houden (UDP-achtig gedrag komt bij WebSocket niet voor, maar een klokcorrectie kan schuiven).
    const last = p.samples[p.samples.length - 1];
    if (last && Math.abs(t - last.t) > 5) p.samples.length = 0; // andere klok of lang weg: opnieuw beginnen
    else if (last && t <= last.t) return;
    p.samples.push({ t, brake: v.getFloat32(12, true), data });
    if (p.samples.length > KEEP) p.samples.shift();
    p.lastSeen = now;
  }

  /**
   * Serverklok: elk bericht komt iets na zijn tijdstempel binnen, dus de grootste schatting is de
   * beste (die met de minste vertraging).
   */
  private syncClock(now: number | undefined) {
    if (typeof now !== 'number') return;
    const off = now - Date.now();
    if (this.clockOffset === null || off > this.clockOffset) this.clockOffset = off;
  }

  private sendPing(n: number) {
    clearTimeout(this.pingTimer);
    if (!this.online) return;
    this.sendJson({ t: 'ping', c: performance.now() });
    this.pingTimer = window.setTimeout(() => this.sendPing(n + 1), n < 5 ? PING_FAST : PING_SLOW);
  }

  private setSession(s: Session | null) {
    const prev = this.session?.phase ?? null;
    this.session = s;
    this.onSession?.(prev);
  }

  private addPlayer(id: number, name: string, circuit: string) {
    if (id === this.myId) return;
    this.players.set(id, { id, name, circuit, samples: [], offset: null, lastSeen: 0 });
  }

  private fail(message: string) {
    this.error = message;
    const ws = this.ws;
    this.ws = null;
    ws?.close();
    this.players.clear();
    this.setSession(null);
    this.setStatus('error');
  }

  private setStatus(s: NetStatus) {
    this.status = s;
    if (s !== 'error') this.error = '';
    this.onChange?.();
  }
}
