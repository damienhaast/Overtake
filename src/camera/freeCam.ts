import { Euler, Vector3, type PerspectiveCamera } from 'three/webgpu';

/** Vrije camera: snelheden en gevoeligheid. */
const FREE = {
  /** Vliegsnelheid (m/s); muiswiel verandert hem tussen min en max, Shift = × boost. */
  speed: 7,
  minSpeed: 1,
  maxSpeed: 60,
  boost: 2.5,
  /** Radialen per pixel muisbeweging. */
  sensitivity: 0.0025,
  /** Afvlakking (1/s): hoe snel de camera op gang komt / uitrolt en hoe snel de kijkrichting de muis
   *  volgt. Lager = zachter. */
  moveSmooth: 4,
  lookSmooth: 10,
  fov: 62,
};

/**
 * Vrije camera (P aan/uit): het spel staat stil en je vliegt los door de wereld.
 *  - W/S/A/D of pijltjes: vooruit/achteruit/opzij, E/Q: omhoog/omlaag, Shift: sneller
 *  - muis slepen (linker- of rechterknop): rondkijken; muiswiel: vliegsnelheid
 */
export class FreeCam {
  active = false;
  private readonly camera: PerspectiveCamera;
  private readonly isDown: (code: string) => boolean;
  /** Gewenste kijkrichting (muis) en de afgevlakte die de camera echt heeft. */
  private readonly euler = new Euler(0, 0, 0, 'YXZ');
  private readonly view = new Euler(0, 0, 0, 'YXZ');
  private readonly move = new Vector3();
  private readonly vel = new Vector3();
  private speed = FREE.speed;
  private savedFov = 60;
  private dragging = -1;
  private lastX = 0;
  private lastY = 0;
  private readonly listeners = new AbortController();

  constructor(camera: PerspectiveCamera, dom: HTMLElement, isDown: (code: string) => boolean) {
    this.camera = camera;
    this.isDown = isDown;
    const { signal } = this.listeners;
    dom.addEventListener('contextmenu', (e) => e.preventDefault(), { signal });
    dom.addEventListener('pointerdown', (e) => {
      if (!this.active || this.dragging !== -1) return;
      this.dragging = e.pointerId;
      this.lastX = e.clientX;
      this.lastY = e.clientY;
      dom.setPointerCapture(e.pointerId);
    }, { signal });
    dom.addEventListener('pointermove', (e) => {
      if (!this.active || e.pointerId !== this.dragging) return;
      const k = FREE.sensitivity;
      this.euler.y -= (e.clientX - this.lastX) * k;
      this.euler.x = Math.max(-1.55, Math.min(1.55, this.euler.x - (e.clientY - this.lastY) * k));
      this.lastX = e.clientX;
      this.lastY = e.clientY;
    }, { signal });
    const stop = (e: PointerEvent) => {
      if (e.pointerId !== this.dragging) return;
      this.dragging = -1;
      if (dom.hasPointerCapture(e.pointerId)) dom.releasePointerCapture(e.pointerId);
    };
    dom.addEventListener('pointerup', stop, { signal });
    dom.addEventListener('pointercancel', stop, { signal });
    dom.addEventListener('wheel', (e) => {
      if (!this.active) return;
      e.preventDefault();
      this.speed = Math.max(FREE.minSpeed, Math.min(FREE.maxSpeed, this.speed * Math.pow(1.0015, -e.deltaY)));
    }, { passive: false, signal });
  }

  /** Start op de huidige plek en kijkrichting van de camera. */
  enter() {
    this.active = true;
    this.euler.setFromQuaternion(this.camera.quaternion, 'YXZ');
    this.euler.z = 0;
    this.view.copy(this.euler);
    this.vel.set(0, 0, 0);
    this.savedFov = this.camera.fov;
    this.camera.fov = FREE.fov;
    this.camera.updateProjectionMatrix();
  }

  exit() {
    this.active = false;
    this.dragging = -1;
    this.camera.fov = this.savedFov;
    this.camera.updateProjectionMatrix();
  }

  update(dt: number) {
    const d = (a: string, b?: string) => this.isDown(a) || (b ? this.isDown(b) : false);
    this.move.set(
      (d('KeyD', 'ArrowRight') ? 1 : 0) - (d('KeyA', 'ArrowLeft') ? 1 : 0),
      (d('KeyE') ? 1 : 0) - (d('KeyQ') ? 1 : 0),
      (d('KeyS', 'ArrowDown') ? 1 : 0) - (d('KeyW', 'ArrowUp') ? 1 : 0),
    );
    // kijkrichting volgt de muis zacht
    const kl = 1 - Math.exp(-FREE.lookSmooth * dt);
    this.view.x += (this.euler.x - this.view.x) * kl;
    this.view.y += (this.euler.y - this.view.y) * kl;
    this.camera.quaternion.setFromEuler(this.view);
    // gewenste snelheid: vooruit/opzij in de kijkrichting, omhoog/omlaag altijd recht omhoog
    const v = this.speed * (d('ShiftLeft', 'ShiftRight') ? FREE.boost : 1);
    const up = this.move.y;
    this.move.y = 0;
    if (this.move.lengthSq() > 0) this.move.normalize().applyQuaternion(this.camera.quaternion);
    this.move.multiplyScalar(v);
    this.move.y += up * v;
    // optrekken en uitrollen in plaats van direct starten/stoppen
    this.vel.lerp(this.move, 1 - Math.exp(-FREE.moveSmooth * dt));
    this.camera.position.addScaledVector(this.vel, dt);
  }

  dispose() {
    this.listeners.abort();
  }
}
