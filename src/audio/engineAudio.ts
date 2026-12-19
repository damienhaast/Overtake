import workletUrl from './engineWorklet.ts?worker&url';
import type { EngineSoundProfile } from './engineProfiles';

const STORAGE_KEY = 'overtake.audio';

/**
 * Main-thread kant van het motorgeluid: AudioContext + worklet + volume.
 * Browsers starten audio pas na een gebruikersactie: start() wordt bij de eerste toets of klik aangeroepen.
 * Meerdere auto's later: één EngineAudio per auto, elk met een eigen profiel (en evt. panning).
 */
export class EngineAudio {
  private ctx: AudioContext | null = null;
  private node: AudioWorkletNode | null = null;
  private master: GainNode | null = null;
  private starting: Promise<void> | null = null;
  private disposed = false;
  private profile: EngineSoundProfile;

  /** Instellingen (bewaard in localStorage). */
  readonly settings = { volume: 0.7, muted: false };

  constructor(profile: EngineSoundProfile) {
    this.profile = profile;
    try {
      Object.assign(this.settings, JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}'));
    } catch {
      /* negeren */
    }
  }

  start(): Promise<void> {
    if (this.disposed) return Promise.resolve();
    if (this.ctx) return this.ctx.resume();
    this.starting ??= (async () => {
      const ctx = new AudioContext({ latencyHint: 'interactive' });
      try {
        await ctx.audioWorklet.addModule(workletUrl);
      } catch (err) {
        void ctx.close();
        throw err;
      }
      if (this.disposed) {
        void ctx.close();
        return;
      }
      const node = new AudioWorkletNode(ctx, 'engine-sound', { numberOfInputs: 0, outputChannelCount: [2] });
      const master = ctx.createGain();
      master.gain.value = 0; // stil beginnen; applyVolume() fadet naar het juiste niveau
      node.connect(master).connect(ctx.destination);
      this.ctx = ctx;
      this.node = node;
      this.master = master;
      this.setProfile(this.profile);
      this.applyVolume();
      await ctx.resume();
    })().finally(() => (this.starting = null)); // bij een fout volgende keer opnieuw proberen
    return this.starting;
  }

  /** True zodra de audio echt speelt (na een gebruikersactie). */
  get running() {
    return this.ctx?.state === 'running';
  }

  setProfile(p: EngineSoundProfile) {
    this.profile = p;
    this.node?.port.postMessage({ type: 'profile', profile: p });
  }

  /** Eén keer per frame: toerental, gas naar de motor (0..1) en snelheid (m/s). */
  update(rpm: number, throttle: number, speed: number) {
    this.node?.port.postMessage({ type: 'state', rpm, throttle, speed });
  }

  setMuted(m: boolean) {
    this.settings.muted = m;
    this.applyVolume();
  }

  private applyVolume() {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(this.settings));
    if (!this.ctx || !this.master) return;
    const v = this.settings.muted ? 0 : this.settings.volume;
    this.master.gain.setTargetAtTime(v * v, this.ctx.currentTime, 0.03); // kwadratisch voelt natuurlijker
  }

  dispose() {
    this.disposed = true;
    this.node?.disconnect();
    void this.ctx?.close();
    this.ctx = null;
    this.node = null;
    this.master = null;
  }
}
