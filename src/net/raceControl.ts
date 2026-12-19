import type { Multiplayer, Session } from './multiplayer';
import type { RemoteCars } from './remoteCars';
import type { LapTimer } from '../track/lapTimer';
import type { TrackProgress } from '../track/progress';
import { SessionHud, fmtMs, type ResultRow, type StandingRow } from '../ui/sessionHud';

/**
 * Online sessies aan de kant van de game: kwalificatie (geldige rondes naar de server), de race
 * (op de grid zetten, startlichten, stilstaan tot de lichten uit zijn, rondes tellen, finish) en
 * alles wat daarbij in beeld komt (SessionHud). De server houdt de sessie bij; dit volgt hem.
 */
export interface RaceHooks {
  /** Auto in startvak `slot` zetten (stilstaand, rondetimer gereset). */
  placeOnGrid(slot: number): void;
  /** Eigen positie (wereld). */
  myPos(): ArrayLike<number>;
}

const fmtGap = (ms: number) => `+${(ms / 1000).toFixed(3)}`;
const fmtClock = (ms: number) => {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

export class RaceControl {
  readonly hud: SessionHud;
  /** Race: de auto mag nog niet rijden (op de grid, lichten nog aan). */
  frozen = false;
  /** Bezig met een race (na de start): resetten zet je terug op de baan in plaats van op de grid. */
  racing = false;

  /** Race waarvoor de auto al op de grid is gezet (startAt). */
  private placedFor = 0;
  private crossings = 0;
  private lapBase = 0;
  private finished = false;
  private lightsShown = 0;
  private lastPhase: Session['phase'] | null = null;

  constructor(
    parent: HTMLElement,
    private readonly net: Multiplayer,
    private readonly lap: LapTimer,
    private readonly remotes: RemoteCars,
    private readonly track: TrackProgress,
    private readonly hooks: RaceHooks,
  ) {
    this.hud = new SessionHud(parent, {
      startQuali: () => net.command('quali'),
      endQuali: () => net.command('endQuali'),
      startRace: (laps) => net.command('race', laps),
      endRace: () => net.command('endRace'),
      free: () => net.command('free'),
    });
    net.onSession = () => this.onSession();
    this.onSession();
  }

  /** Geldige ronde gereden (s): in de kwalificatie naar de server. */
  onValidLap(time: number) {
    const s = this.net.session;
    if (s?.phase === 'qualifying' && this.net.serverNow() <= s.endsAt) this.net.sendLap(time);
  }

  /** Na iedere physics-step: race-rondes tellen. */
  afterStep() {
    const s = this.net.session;
    if (!s || s.phase !== 'race' || this.finished || this.placedFor !== s.startAt || this.net.serverNow() < s.startAt) return;
    const done = this.lap.completed - this.lapBase;
    const crossings = (this.lap.current !== null || done > 0 ? 1 : 0) + done;
    if (crossings <= this.crossings) return;
    this.crossings = crossings;
    if (crossings >= s.laps + 1) {
      this.finished = true;
      this.racing = false;
      const ms = this.net.serverNow() - s.startAt;
      this.net.sendProgress(crossings, ms);
      this.hud.flash('FINISH', fmtMs(ms), 4);
    } else {
      this.net.sendProgress(crossings);
      if (crossings >= 2) this.hud.flash(crossings === s.laps ? 'LAATSTE RONDE' : `RONDE ${crossings}/${s.laps}`, '', 1.6);
    }
  }

  /** Elk frame: timer, lichten, standen. */
  update() {
    const net = this.net;
    const s = net.online ? net.session : null;
    if (!s) {
      this.frozen = this.racing = false;
      this.hud.setBar(false);
      this.hud.setStandings(null);
      this.hud.setLights(null);
      this.hud.setResults(null);
      return;
    }
    const now = net.serverNow();
    const host = net.isHost;
    const hostName = net.nameOf(s.host);

    if (s.phase === 'free') {
      this.hud.setBar(true, 'Vrij rijden', host ? '' : `Wacht op ${hostName}`, false, host ? [['quali', 'Start kwalificatie', true]] : []);
      this.hud.setStandings(null);
    } else if (s.phase === 'qualifying') {
      this.hud.setBar(true, 'Kwalificatie', fmtClock(s.endsAt - now), true, host ? [['endQuali', 'Beëindigen']] : []);
      this.hud.setStandings('Kwalificatie', this.qualiRows(s));
    } else if (s.phase === 'results' || s.phase === 'finished') {
      this.hud.setBar(true, s.phase === 'results' ? 'Kwalificatie klaar' : 'Race klaar', '', false, [['results', 'Uitslag']]);
      this.hud.setStandings(null);
    } else {
      // race
      const before = now < s.startAt;
      const inRace = s.grid.includes(net.myId);
      const lapNo = Math.min(Math.max(this.crossings, 1), s.laps);
      const info = before ? 'Naar de grid' : this.finished ? 'Binnen' : inRace ? `Ronde ${lapNo}/${s.laps}` : 'Kijkt mee';
      this.hud.setBar(true, 'Race', info, !before, host ? [['endRace', 'Stoppen']] : []);
      this.hud.setStandings(`Race · ${s.laps} ronden`, this.raceRows(s));
    }

    // Startlichten: 1 per seconde vanaf lightsAt, uit op startAt.
    if (s.phase === 'race' && this.placedFor === s.startAt && now >= s.lightsAt - 1000 && now < s.startAt + 1500) {
      const on = now >= s.startAt ? 0 : Math.min(5, Math.max(0, Math.floor((now - s.lightsAt) / 1000) + 1));
      this.hud.setLights(on);
      if (now >= s.startAt && this.lightsShown !== s.startAt) {
        this.lightsShown = s.startAt;
        this.hud.flash('GO!', '', 1.2);
      }
    } else this.hud.setLights(null);
    this.frozen = s.phase === 'race' && this.placedFor === s.startAt && now < s.startAt;
    this.racing = s.phase === 'race' && this.placedFor === s.startAt && now >= s.startAt && !this.finished;

    if (s.phase === 'results') this.hud.setResults(`q${s.endsAt}`, 'Uitslag kwalificatie', this.qualiResults(s), host, hostName, 'quali');
    else if (s.phase === 'finished') this.hud.setResults(`r${s.startAt}`, 'Uitslag race', this.raceResults(s), host, hostName, 'race');
    else this.hud.setResults(null);
  }

  dispose() {
    this.net.onSession = null;
    this.hud.dispose();
  }

  private onSession() {
    const s = this.net.session;
    const prev = this.lastPhase;
    this.lastPhase = s?.phase ?? null;
    if (!s) return;
    if (s.phase === 'qualifying' && prev !== 'qualifying') {
      // Pas rondes die ná de start beginnen tellen.
      this.lap.reset();
      this.hud.flash('KWALIFICATIE', `${fmtClock(s.endsAt - this.net.serverNow())} · snelste ronde telt`, 3);
    }
    if (s.phase === 'results' && prev === 'qualifying') this.hud.flash('KWALIFICATIE KLAAR', '', 2);
    if (s.phase === 'race' && this.placedFor !== s.startAt && this.net.serverNow() < s.startAt) {
      this.placedFor = s.startAt;
      const slot = s.grid.indexOf(this.net.myId);
      this.hooks.placeOnGrid(slot < 0 ? s.grid.length : slot);
      this.lapBase = this.lap.completed;
      this.crossings = 0;
      this.finished = false;
      this.hud.flash('RACE', slot < 0 ? 'je doet niet mee aan deze race' : `startplek ${slot + 1} · ${s.laps} ronden`, 3);
    }
  }

  private qualiRows(s: Session): StandingRow[] {
    const list = Object.entries(s.quali).sort((a, b) => a[1].best - b[1].best);
    const p1 = list[0]?.[1].best ?? 0;
    return list.map(([id, q], i) => ({ id: Number(id), name: q.name, value: i === 0 ? fmtMs(q.best) : fmtGap(q.best - p1), me: Number(id) === this.net.myId }));
  }

  private qualiResults(s: Session): ResultRow[] {
    const list = Object.entries(s.quali).sort((a, b) => a[1].best - b[1].best);
    const p1 = list[0]?.[1].best ?? 0;
    return list.map(([id, q], i) => ({ name: q.name, time: fmtMs(q.best), gap: i ? fmtGap(q.best - p1) : '', me: Number(id) === this.net.myId }));
  }

  /** Racevolgorde: binnen op tijd, daarna op afgelegde afstand (rondes + plek op de baan). */
  private raceRows(s: Session): StandingRow[] {
    const L = this.track.length;
    const dist = (crossings: number, x: number, z: number, key: number) => (crossings - 1) * L + this.track.locate(key, x, z);
    const rows: (StandingRow & { key: number; time: number | null })[] = [];
    const me = this.hooks.myPos();
    const poses = new Map(this.remotes.poses());
    for (const [ids, r] of Object.entries(s.race)) {
      const id = Number(ids);
      const isMe = id === this.net.myId;
      const pose = isMe ? me : poses.get(id);
      const crossings = isMe ? Math.max(this.crossings, r.crossings) : r.crossings;
      // Vóór de start (of zonder positie): de startvolgorde.
      const gridAt = s.grid.indexOf(id) < 0 ? s.grid.length : s.grid.indexOf(id);
      const started = this.net.serverNow() >= s.startAt;
      const key = r.time !== null ? Infinity : started && pose ? dist(crossings, pose[0], pose[2], id) : -1e9 - gridAt;
      const lapNo = Math.min(Math.max(crossings, 1), s.laps);
      rows.push({ id, name: r.name, me: isMe, time: r.time, key, done: r.time !== null, value: r.time !== null ? fmtMs(r.time) : `R${lapNo}` });
    }
    rows.sort((a, b) => (a.time !== null && b.time !== null ? a.time - b.time : b.key - a.key));
    return rows;
  }

  private raceResults(s: Session): ResultRow[] {
    const list = Object.entries(s.race).sort((a, b) => {
      const ta = a[1].time, tb = b[1].time;
      if (ta !== null && tb !== null) return ta - tb;
      if (ta !== null) return -1;
      if (tb !== null) return 1;
      return b[1].crossings - a[1].crossings;
    });
    const p1 = list[0]?.[1].time ?? 0;
    return list.map(([id, r], i) => ({
      name: r.name,
      time: r.time !== null ? fmtMs(r.time) : 'DNF',
      gap: r.time !== null && i ? fmtGap(r.time - p1) : r.time === null ? `${Math.max(0, r.crossings - 1)}/${s.laps} r.` : '',
      me: Number(id) === this.net.myId,
    }));
  }
}
