/**
 * De game als app: service worker registreren (public/sw.js) en de installatie van Chrome/Edge
 * ("App installeren") onthouden, zodat het homescherm er een eigen knop voor kan tonen. Op Android
 * wordt het dan een echte app (WebAPK) in de app-lijst, die Game Launcher / Game Booster kan
 * toevoegen.
 */
interface InstallPrompt extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

let prompt: InstallPrompt | null = null;
const listeners = new Set<() => void>();
const changed = () => listeners.forEach((fn) => fn());

export function setupApp() {
  if (import.meta.env.PROD && 'serviceWorker' in navigator) {
    const register = () => void navigator.serviceWorker.register('/sw.js').catch((e) => console.warn('[overtake] service worker:', e));
    if (document.readyState === 'complete') register();
    else window.addEventListener('load', register, { once: true });
  }
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault(); // eigen knop op het homescherm in plaats van de balk van de browser
    prompt = e as InstallPrompt;
    changed();
  });
  window.addEventListener('appinstalled', () => {
    prompt = null;
    changed();
  });
}

/** Draait als geïnstalleerde app (eigen venster / volledig scherm)? */
const isInstalledApp = () => matchMedia('(display-mode: fullscreen), (display-mode: standalone)').matches;

/** De browser biedt installeren aan. */
export const canInstall = () => prompt !== null && !isInstalledApp();

/** Installatievenster van de browser openen. */
export async function installApp() {
  const p = prompt;
  if (!p) return;
  prompt = null;
  await p.prompt();
  await p.userChoice.catch(() => null);
  changed();
}

/** Bericht als installeren mogelijk wordt of klaar is. */
export function onInstallChange(fn: () => void) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
