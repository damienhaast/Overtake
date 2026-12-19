import { Vector3, type PerspectiveCamera, type Scene } from 'three/webgpu';
import type { RemoteBodies } from '../physics/remoteBodies';
import type { CarVisual } from '../render/carModel';
import { createCarLights } from '../render/carLights';
import { GhostCar, STRIDE } from '../vehicle/ghost';
import { MULTIPLAYER } from '../config';
import type { Multiplayer, NetPlayer } from './multiplayer';
import { Predictor } from './predict';

/**
 * Andere spelers als gewone (dichte) auto's. Met `bodies` zijn ze ook botsbaar (kinematische body
 * op dezelfde stand als wat je ziet). Elke auto staat waar hij nu is, niet waar hij was toen zijn
 * laatste bericht vertrok (zie predict.ts). Zo zien beide spelers dezelfde afstand. Boven elke
 * auto een naamlabel (HTML, meegeschoven met de camera).
 */
const CSS = `
.nametag { position: fixed; left: 0; top: 0; z-index: 4; padding: 3px 8px; border-radius: 6px; background: #000000a0; color: #fff;
  font: 600 12px/1.2 system-ui, sans-serif; white-space: nowrap; pointer-events: none; user-select: none; will-change: transform; }
.nametag[hidden] { display: none; }
`;

interface Remote {
  car: GhostCar;
  lights: { update(brake: number): void };
  tag: HTMLDivElement;
  name: string;
  /** Stand van nu (pos xyz + quat xyzw) en of hij er is; voor de botsbody. */
  pose: Float32Array;
  live: boolean;
  predict: Predictor;
}

export class RemoteCars {
  private readonly cars = new Map<number, Remote>();
  private readonly style: HTMLStyleElement;
  private readonly v = new Vector3();

  constructor(
    private readonly net: Multiplayer,
    private readonly visual: CarVisual,
    private readonly scene: Scene,
    private readonly parent: HTMLElement,
    private readonly night: boolean,
    private readonly bodies: RemoteBodies | null = null,
  ) {
    this.style = document.createElement('style');
    this.style.textContent = CSS;
    document.head.appendChild(this.style);
  }

  /**
   * Eén keer per frame, vóór de physics (ook als het spel stilstaat): auto's toevoegen/weghalen en
   * neerzetten waar ze zijn op `local` (ms, de tijd van dit frame).
   */
  update(local: number) {
    const now = this.net.time(local);
    const heard = performance.now() / 1000;
    const seen = new Set<number>();
    for (const p of this.net.others()) {
      seen.add(p.id);
      let r = this.cars.get(p.id);
      if (!r) r = this.add(p);
      if (r.name !== p.name) r.tag.textContent = r.name = p.name;
      this.place(r, p, now, heard);
    }
    for (const [id, r] of this.cars) if (!seen.has(id)) this.remove(id, r);
  }

  /** Naamlabels, met de camera van dit frame. */
  labels(camera: PerspectiveCamera) {
    for (const r of this.cars.values()) this.label(r, camera);
  }

  /**
   * Vóór de physics-steps van een frame: elke botsbody in `dt` seconden simulatie naar de laatst
   * getekende stand laten bewegen.
   */
  stepBodies(dt: number) {
    if (!this.bodies) return;
    for (const [id, r] of this.cars) {
      if (r.live) this.bodies.moveTo(id, r.pose, r.pose.subarray(3), dt);
      else this.bodies.remove(id);
    }
  }

  /** Huidige stand (pos xyz + quat xyzw) van elke andere auto die er is. */
  *poses(): Iterable<[number, Float32Array]> {
    for (const [id, r] of this.cars) if (r.live) yield [id, r.pose];
  }

  /** Aantal andere auto's in beeld (voor de UI). */
  get count() {
    return this.cars.size;
  }

  dispose() {
    for (const [id, r] of this.cars) this.remove(id, r);
    this.style.remove();
  }

  private add(p: NetPlayer): Remote {
    const car = new GhostCar(this.visual, { opaque: true });
    car.root.visible = false;
    this.scene.add(car.root);
    const tag = document.createElement('div');
    tag.className = 'nametag';
    tag.hidden = true;
    tag.textContent = p.name;
    this.parent.appendChild(tag);
    const r: Remote = { car, lights: createCarLights(car, this.night), tag, name: p.name, pose: new Float32Array(7), live: false, predict: new Predictor(STRIDE) };
    this.cars.set(p.id, r);
    return r;
  }

  private remove(id: number, r: Remote) {
    this.bodies?.remove(id);
    r.car.dispose();
    r.tag.remove();
    this.cars.delete(id);
  }

  private place(r: Remote, p: NetPlayer, now: number, heard: number) {
    const s = p.samples;
    if (!s.length || heard - p.lastSeen > MULTIPLAYER.timeout) {
      r.car.root.visible = false;
      r.live = false;
      return;
    }
    const d = r.predict.update(s, now);
    r.car.pose(d, 0, d, 0, 0);
    r.pose.set(d.subarray(0, 7));
    r.live = true;
    r.lights.update(s[s.length - 1].brake);
  }

  private label(r: Remote, camera: PerspectiveCamera) {
    const root = r.car.root;
    const dist = root.visible ? camera.position.distanceTo(root.position) : Infinity;
    const p = this.v.copy(root.position).setY(root.position.y + 1.7).project(camera);
    const show = dist < MULTIPLAYER.labelRange && p.z < 1 && Math.abs(p.x) < 1.1 && Math.abs(p.y) < 1.1;
    if (r.tag.hidden === show) r.tag.hidden = !show;
    if (!show) return;
    const x = (p.x * 0.5 + 0.5) * window.innerWidth;
    const y = (-p.y * 0.5 + 0.5) * window.innerHeight;
    r.tag.style.transform = `translate(-50%, -100%) translate(${x.toFixed(1)}px, ${y.toFixed(1)}px)`;
    r.tag.style.opacity = String(Math.min(1, Math.max(0.35, 1.4 - dist / MULTIPLAYER.labelRange)));
  }
}
