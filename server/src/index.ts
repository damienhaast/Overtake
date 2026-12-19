import { DurableObject } from 'cloudflare:workers';

/**
 * Overtake-lobbyserver (Cloudflare Worker + Durable Object).
 *
 * Elke lobby (code van 4–8 letters/cijfers) is één Durable Object: één plek waar alle spelers van die
 * lobby met een WebSocket aan hangen. De server rekent niets uit; hij geeft elke speler een nummer,
 * houdt naam en circuit bij en stuurt de autostanden van iedereen door naar de rest.
 *
 * Daarnaast houdt hij de sessie bij: vrij rijden → kwalificatie (15 min, de lobbybeheerder start en
 * kan afbreken) → uitslag → race (grid op kwalificatievolgorde) → einduitslag. De beheerder is wie
 * het eerst binnen was; gaat die weg, dan wordt het de volgende.
 *
 * Berichten (zie src/net/multiplayer.ts in de game):
 *  - tekst (JSON), speler → server: {t:'hello', v, name, circuit} · {t:'name', name}
 *    · {t:'cmd', cmd:'quali'|'endQuali'|'race'|'free', laps?} (alleen de beheerder)
 *    · {t:'lap', ms} (geldige ronde in de kwalificatie) · {t:'progress', crossings, ms?} (race)
 *    · {t:'ping', c} → {t:'pong', c, now}: voor de gedeelde klok
 *  - tekst (JSON), server → speler: {t:'welcome', id, players} · {t:'join', ...} · {t:'leave', id}
 *    · {t:'name', id, name} · {t:'error', reason} · {t:'session', s, now}
 *  - binair, speler → server: autostand (STATE_BYTES); server → anderen: 4 bytes spelernummer + die stand.
 */

export interface Env {
  LOBBY: DurableObjectNamespace<Lobby>;
}

/** Protocolversie: oudere/nieuwere games kunnen niet samen in een lobby. */
const PROTOCOL = 2;
/** Een volle grid: 20 startvakken. */
const MAX_PLAYERS = 20;
/** Grootte van één autostand: 8 (tijd, f64) + 4 (rem, f32) + 40 × 4 (stand, f32). */
const STATE_BYTES = 8 + 4 + 40 * 4;
/** Meer standen per seconde dan dit van één speler wordt weggegooid (de game stuurt er 30). */
const MAX_STATES_PER_SEC = 40;
const LOBBY_CODE = /^[A-Z0-9]{4,8}$/;
/** Duur van de kwalificatie (ms). */
const QUALI_MS = 15 * 60 * 1000;
/** Van "race starten" tot het eerste rode licht (ms): tijd om iedereen op de grid te zetten. */
const GRID_MS = 6000;
/** Na de winnaar hebben de anderen nog zo lang (ms) om te finishen. */
const FINISH_GRACE_MS = 120 * 1000;
const RACE_LAPS = [1, 3, 5, 10, 15, 20];

type Phase = 'free' | 'qualifying' | 'results' | 'race' | 'finished';

interface Session {
  phase: Phase;
  /** Lobbybeheerder (spelernummer). */
  host: number;
  /** Kwalificatie: einde (server-ms). */
  endsAt: number;
  /** Snelste geldige kwalificatieronde per speler (ms), met naam (blijft staan als hij weggaat). */
  quali: Record<string, { name: string; best: number }>;
  /** Race: startvolgorde (spelernummers), aantal ronden, eerste rode licht en lichten uit (server-ms). */
  grid: number[];
  laps: number;
  lightsAt: number;
  startAt: number;
  /** Race per speler: keren over de lijn sinds de start, en de finishtijd (ms) als hij binnen is. */
  race: Record<string, { name: string; crossings: number; time: number | null }>;
  /** Race: uiterlijke einde (server-ms) na de eerste finisher. */
  closesAt: number;
}

const freshSession = (host = 0): Session => ({
  phase: 'free', host, endsAt: 0, quali: {}, grid: [], laps: 5, lightsAt: 0, startAt: 0, race: {}, closesAt: 0,
});

interface Player {
  id: number;
  name: string;
  circuit: string;
}
interface Attachment extends Partial<Player> {
  joined: boolean;
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    const m = url.pathname.match(/^\/lobby\/([A-Za-z0-9]+)$/);
    if (!m) return new Response('Overtake lobbyserver', { status: url.pathname === '/' ? 200 : 404 });
    const code = m[1].toUpperCase();
    if (!LOBBY_CODE.test(code)) return new Response('ongeldige lobbycode', { status: 400 });
    if (req.headers.get('Upgrade') !== 'websocket') return new Response('verwacht een WebSocket', { status: 426 });
    return env.LOBBY.get(env.LOBBY.idFromName(code)).fetch(req);
  },
} satisfies ExportedHandler<Env>;

export class Lobby extends DurableObject<Env> {
  /** Ontvangen standen per speler in de lopende seconde (tegen spam); gaat verloren bij hibernation, dat is prima. */
  private rate = new Map<number, { second: number; count: number }>();
  /** Sessie; staat ook in storage (de lobby kan tussendoor uit het geheugen gaan). */
  private session: Session | null = null;

  private async getSession(): Promise<Session> {
    if (!this.session) this.session = (await this.ctx.storage.get<Session>('session')) ?? freshSession();
    return this.session;
  }

  private async saveSession(s: Session) {
    this.session = s;
    await this.ctx.storage.put('session', s);
    const msg = JSON.stringify({ t: 'session', s, now: Date.now() });
    this.broadcast(msg, null);
  }

  async fetch(): Promise<Response> {
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment({ joined: false } satisfies Attachment);
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws: WebSocket, msg: string | ArrayBuffer) {
    const me = ws.deserializeAttachment() as Attachment;
    if (typeof msg !== 'string') {
      if (!me.joined || msg.byteLength !== STATE_BYTES || this.tooFast(me.id!)) return;
      const out = new Uint8Array(4 + STATE_BYTES);
      new DataView(out.buffer).setUint32(0, me.id!, true);
      out.set(new Uint8Array(msg), 4);
      this.broadcast(out, ws);
      return;
    }
    let data: { t?: string; v?: number; name?: unknown; circuit?: unknown; cmd?: unknown; laps?: unknown; ms?: unknown; crossings?: unknown; c?: unknown };
    try {
      data = JSON.parse(msg);
    } catch {
      return;
    }
    if (data.t === 'ping') {
      // Klok gelijkzetten (zie SharedClock in de game).
      if (typeof data.c === 'number') ws.send(JSON.stringify({ t: 'pong', c: data.c, now: Date.now() }));
    } else if (data.t === 'hello' && !me.joined) {
      if (data.v !== PROTOCOL) return this.refuse(ws, 'version');
      const others = this.players();
      if (others.length >= MAX_PLAYERS) return this.refuse(ws, 'full');
      const player: Player = {
        id: others.reduce((max, p) => Math.max(max, p.id), 0) + 1,
        name: cleanName(data.name),
        circuit: typeof data.circuit === 'string' ? data.circuit.slice(0, 40) : '',
      };
      ws.serializeAttachment({ ...player, joined: true } satisfies Attachment);
      const session = await this.getSession();
      if (!others.length || !others.some((p) => p.id === session.host)) {
        // Eerste in de lobby (of de beheerder is weg): beheerder; een lege lobby begint opnieuw.
        if (!others.length) Object.assign(session, freshSession());
        session.host = player.id;
        await this.ctx.storage.put('session', session);
      }
      ws.send(JSON.stringify({ t: 'welcome', id: player.id, players: others, session, now: Date.now() }));
      this.broadcast(JSON.stringify({ t: 'join', ...player }), ws);
      if (session.host === player.id && others.length) await this.saveSession(session);
    } else if (data.t === 'name' && me.joined) {
      const name = cleanName(data.name);
      ws.serializeAttachment({ ...me, name } satisfies Attachment);
      this.broadcast(JSON.stringify({ t: 'name', id: me.id, name }), ws);
    } else if (data.t === 'cmd' && me.joined) {
      await this.command(me as Player, data.cmd, data.laps);
    } else if (data.t === 'lap' && me.joined) {
      const s = await this.getSession();
      const ms = Number(data.ms);
      if (s.phase !== 'qualifying' || !(ms > 20_000 && ms < 1_200_000) || Date.now() > s.endsAt + 2000) return;
      const key = String(me.id);
      const cur = s.quali[key];
      if (cur && cur.best <= ms) return;
      s.quali[key] = { name: me.name!, best: Math.round(ms) };
      await this.saveSession(s);
    } else if (data.t === 'progress' && me.joined) {
      const s = await this.getSession();
      const r = s.race[String(me.id)];
      const crossings = Math.floor(Number(data.crossings));
      if (s.phase !== 'race' || !r || r.time !== null || !(crossings > r.crossings) || crossings > s.laps + 1) return;
      r.crossings = crossings;
      if (crossings >= s.laps + 1) {
        // Binnen: eigen gemeten tijd, maar niet sneller dan de serverklok toelaat.
        const ms = Number(data.ms);
        const elapsed = Date.now() - s.startAt;
        r.time = Math.round(ms > 0 && ms < elapsed + 1500 ? ms : elapsed);
        if (!s.closesAt) {
          s.closesAt = Date.now() + FINISH_GRACE_MS;
          await this.ctx.storage.setAlarm(s.closesAt);
        }
        if (this.raceDone(s)) s.phase = 'finished';
      }
      await this.saveSession(s);
    }
  }

  /** Opdracht van de lobbybeheerder. */
  private async command(me: Player, cmd: unknown, laps: unknown) {
    const s = await this.getSession();
    if (s.host !== me.id) return;
    const now = Date.now();
    if (cmd === 'quali' && s.phase !== 'qualifying' && s.phase !== 'race') {
      Object.assign(s, freshSession(s.host), { phase: 'qualifying', endsAt: now + QUALI_MS });
      await this.ctx.storage.setAlarm(s.endsAt);
    } else if (cmd === 'endQuali' && s.phase === 'qualifying') {
      s.phase = 'results';
      s.endsAt = now;
    } else if (cmd === 'race' && s.phase !== 'race') {
      const players = this.players();
      const timed = Object.entries(s.quali).sort((a, b) => a[1].best - b[1].best).map(([id]) => Number(id));
      // Grid: kwalificatievolgorde, daarna wie geen tijd heeft (op volgorde van binnenkomst).
      s.grid = [...timed.filter((id) => players.some((p) => p.id === id)), ...players.map((p) => p.id).filter((id) => !timed.includes(id)).sort((a, b) => a - b)];
      s.laps = RACE_LAPS.includes(Number(laps)) ? Number(laps) : 5;
      s.lightsAt = now + GRID_MS;
      // 5 lichten, 1 s na elkaar; daarna gaan ze na 0,5–2,5 s uit
      s.startAt = s.lightsAt + 4000 + 500 + Math.round(Math.random() * 2000);
      s.race = Object.fromEntries(players.map((p) => [String(p.id), { name: p.name, crossings: 0, time: null }]));
      s.closesAt = 0;
      s.phase = 'race';
      await this.ctx.storage.deleteAlarm();
    } else if (cmd === 'endRace' && s.phase === 'race') {
      s.phase = 'finished';
    } else if (cmd === 'free') {
      Object.assign(s, freshSession(s.host));
      await this.ctx.storage.deleteAlarm();
    } else return;
    await this.saveSession(s);
  }

  /** Iedereen die nog in de lobby zit en meedoet, is binnen. */
  private raceDone(s: Session) {
    const here = new Set(this.players().map((p) => String(p.id)));
    return Object.entries(s.race).every(([id, r]) => r.time !== null || !here.has(id));
  }

  /** Einde kwalificatie of einde race (wachttijd na de winnaar). */
  async alarm() {
    const s = await this.getSession();
    const now = Date.now();
    if (s.phase === 'qualifying' && now >= s.endsAt - 50) s.phase = 'results';
    else if (s.phase === 'race' && s.closesAt && now >= s.closesAt - 50) s.phase = 'finished';
    else return;
    await this.saveSession(s);
  }

  async webSocketClose(ws: WebSocket) {
    await this.leave(ws);
  }

  async webSocketError(ws: WebSocket) {
    await this.leave(ws);
  }

  private async leave(ws: WebSocket) {
    const me = ws.deserializeAttachment() as Attachment;
    if (!me.joined) return;
    ws.serializeAttachment({ joined: false } satisfies Attachment);
    this.rate.delete(me.id!);
    this.broadcast(JSON.stringify({ t: 'leave', id: me.id }), ws);
    try {
      ws.close(1000, 'bye');
    } catch {
      /* al dicht */
    }
    const s = await this.getSession();
    const left = this.players();
    if (!left.length) {
      // Lege lobby: sessie weg, timers uit.
      this.session = null;
      await this.ctx.storage.deleteAlarm();
      await this.ctx.storage.deleteAll();
      return;
    }
    let changed = false;
    if (s.host === me.id) {
      s.host = Math.min(...left.map((p) => p.id));
      changed = true;
    }
    if (s.phase === 'race' && s.closesAt && this.raceDone(s)) {
      s.phase = 'finished';
      changed = true;
    }
    if (changed) await this.saveSession(s);
  }

  private refuse(ws: WebSocket, reason: string) {
    ws.send(JSON.stringify({ t: 'error', reason }));
    ws.close(1008, reason);
  }

  /** Alle spelers die al binnen zijn. */
  private players(): Player[] {
    const out: Player[] = [];
    for (const ws of this.ctx.getWebSockets()) {
      const a = ws.deserializeAttachment() as Attachment;
      if (a.joined) out.push({ id: a.id!, name: a.name!, circuit: a.circuit! });
    }
    return out;
  }

  private broadcast(msg: string | Uint8Array, except: WebSocket | null) {
    for (const ws of this.ctx.getWebSockets()) {
      if (ws === except || !(ws.deserializeAttachment() as Attachment).joined) continue;
      try {
        ws.send(msg);
      } catch {
        /* verbinding net weg: webSocketClose ruimt op */
      }
    }
  }

  private tooFast(id: number) {
    const second = Math.floor(Date.now() / 1000);
    let r = this.rate.get(id);
    if (!r || r.second !== second) this.rate.set(id, (r = { second, count: 0 }));
    return ++r.count > MAX_STATES_PER_SEC;
  }
}

function cleanName(name: unknown): string {
  const s = typeof name === 'string' ? name.replace(/[\u0000-\u001f\u007f<>]/g, '').trim().slice(0, 20) : '';
  return s || 'Speler';
}
