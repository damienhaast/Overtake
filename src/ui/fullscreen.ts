/**
 * Volledig scherm (met de -webkit-variant voor oudere Safari/iPad). Op een telefoon ook het scherm
 * liggend vastzetten als dat mag (Android Chrome; alleen in volledig scherm).
 * iPhone-Safari kent geen volledig scherm voor pagina's: daar is `supported` false en verbergen we de
 * knop (via 'Zet op beginscherm' start het spel wel schermvullend, zie manifest.webmanifest).
 */
type WebkitDoc = Document & { webkitFullscreenElement?: Element | null; webkitFullscreenEnabled?: boolean; webkitExitFullscreen?: () => Promise<void> };
type WebkitEl = HTMLElement & { webkitRequestFullscreen?: () => Promise<void> };
type LockableOrientation = ScreenOrientation & { lock?: (o: string) => Promise<void> };

const doc = document as WebkitDoc;

export const fullscreen = {
  get supported() {
    return !!(doc.fullscreenEnabled || doc.webkitFullscreenEnabled);
  },
  get active() {
    return !!(doc.fullscreenElement || doc.webkitFullscreenElement);
  },
  async toggle() {
    try {
      if (this.active) {
        await (doc.exitFullscreen ?? doc.webkitExitFullscreen)?.call(doc);
        return;
      }
      const root = document.documentElement as WebkitEl;
      if (root.requestFullscreen) await root.requestFullscreen({ navigationUI: 'hide' });
      else await root.webkitRequestFullscreen?.();
      if (matchMedia('(pointer: coarse)').matches) await (screen.orientation as LockableOrientation)?.lock?.('landscape').catch(() => {});
    } catch (err) {
      console.warn('[overtake] volledig scherm mislukt:', err);
    }
  },
  /** Aanroepen bij elke wissel (ook via Esc of de terugknop van de telefoon). */
  onChange(cb: () => void, signal: AbortSignal) {
    document.addEventListener('fullscreenchange', cb, { signal });
    document.addEventListener('webkitfullscreenchange', cb, { signal });
  },
};
