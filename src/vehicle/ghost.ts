import { LessEqualDepth, Mesh, MeshBasicMaterial, Quaternion, Vector3, type Group, type Material, type MeshPhysicalMaterial, type Object3D } from 'three/webgpu';
import { SHADOW_MESH, type CarVisual } from '../render/carModel';
import type { VehicleState } from '../physics/vehicle';
import { DRS } from '../config';

/**
 * Ghost car: je beste ronde rijdt als doorzichtige auto (in zijn eigen kleuren) mee. Ook de basis voor andere spelers
 * (multiplayer): een auto die alleen uit binnenkomende samples wordt getekend, zonder physics.
 *
 * Opname: 20 samples per seconde rondetijd, geïnterpoleerd tussen twee physics-states (dus precies
 * op k / RATE s). Per sample: body (pos + quat), per wiel de lokale positie, de stand zonder het
 * rollen (sturen, camber) en de rolhoek als doorlopend getal (zodat interpoleren tussen samples
 * niet terugdraait), en de DRS-stand. Bewaard per circuit in localStorage (overtake.ghost.<id>).
 */
const RATE = 20;
const WHEELS = 4;
const PER_WHEEL = 3 + 4 + 1;
/** Floats per sample (ook de autostand die online wordt verstuurd, zie net/multiplayer.ts). */
export const STRIDE = 3 + 4 + WHEELS * PER_WHEEL + 1;
/** Langer dan dit (s) is geen ghost waard (stilstaan, verdwalen): opname stopt. */
const MAX_LAP = 600;
const VERSION = 1;
/** Rolhoek wordt modulo dit bewaard (64 omwentelingen): klein genoeg voor Float32, groot t.o.v. één sample. */
const SPIN_MOD = 2 * Math.PI * 64;

/** Uiterlijk: de echte kleuren van de auto, half doorzichtig; vervaagt als hij dicht bij je eigen auto is. */
const LOOK = { opacity: 0.45, fadeNear: 4, fadeFar: 12 };

export interface GhostLap {
  /** Rondetijd (s). */
  time: number;
  samples: Float32Array;
}

const X = new Vector3(1, 0, 0);
const qTmp = new Quaternion();
const qTwist = new Quaternion();

/** Draaiing rond de eigen X-as (het rollen) uit een wielquaternion halen: q = swing · twist(X). */
function splitSpin(q: readonly number[], swingOut: Quaternion): number {
  const angle = 2 * Math.atan2(q[0], q[3]);
  qTwist.setFromAxisAngle(X, angle);
  swingOut.set(q[0], q[1], q[2], q[3]).multiply(qTwist.invert());
  return angle;
}
const wrap = (a: number) => a - 2 * Math.PI * Math.round(a / (2 * Math.PI));

export class GhostRecorder {
  private buf = new Float32Array(STRIDE * RATE * 120);
  private count = 0;
  private recording = false;
  private nextT = 0;
  /** Doorlopende rolhoek per wiel bij de vorige en de huidige physics-state. */
  private readonly spinPrev = new Float64Array(WHEELS);
  private readonly spinCurr = new Float64Array(WHEELS);
  private readonly rawPrev = new Float64Array(WHEELS);
  private readonly swingA = new Quaternion();
  private readonly swingB = new Quaternion();
  private readonly qa = new Quaternion();
  private readonly qb = new Quaternion();

  /** Nieuwe ronde (net over de lijn). */
  begin() {
    this.count = 0;
    this.nextT = 0;
    this.recording = true;
  }

  /** Lopende opname weggooien (reset, achteruit over de lijn). */
  cancel() {
    this.recording = false;
    this.count = 0;
  }

  /** Na iedere physics-step: houdt de rolhoek bij en neemt samples tot `lapTime` (null = geen ronde). */
  step(prev: VehicleState, curr: VehicleState, lapTime: number | null, dt: number) {
    for (let i = 0; i < WHEELS; i++) {
      const raw = splitSpin(curr.wheels[i].quat, this.swingB);
      this.spinPrev[i] = this.spinCurr[i];
      this.spinCurr[i] += wrap(raw - this.rawPrev[i]);
      this.rawPrev[i] = raw;
    }
    if (!this.recording || lapTime === null) return;
    if (lapTime > MAX_LAP) return this.cancel();
    while (this.nextT <= lapTime) {
      const alpha = Math.min(1, Math.max(0, 1 - (lapTime - this.nextT) / dt));
      this.sample(prev, curr, alpha);
      this.nextT = (this.count) / RATE;
    }
  }

  /** De opname tot en met `time` (de afgeronde ronde), of null. */
  finish(time: number): GhostLap | null {
    if (!this.recording || this.count < 2) return null;
    const n = Math.min(this.count, Math.floor(time * RATE) + 1);
    return { time, samples: this.buf.slice(0, n * STRIDE) };
  }

  private sample(a: VehicleState, b: VehicleState, t: number) {
    if ((this.count + 1) * STRIDE > this.buf.length) {
      const bigger = new Float32Array(this.buf.length * 2);
      bigger.set(this.buf);
      this.buf = bigger;
    }
    this.writeSample(a, b, t, this.buf, this.count * STRIDE);
    this.buf[this.count * STRIDE + STRIDE - 1] = 0; // DRS: zie setDrs
    this.count++;
  }

  /**
   * De stand van nu (laatste physics-state) in `out` zetten, in hetzelfde formaat als een sample: om
   * online te versturen. Werkt ook als er geen ronde wordt opgenomen.
   */
  snapshot(curr: VehicleState, drs: number, out: Float32Array, o = 0) {
    this.writeSample(curr, curr, 1, out, o);
    out[o + STRIDE - 1] = drs;
  }

  private writeSample(a: VehicleState, b: VehicleState, t: number, s: Float32Array, o: number) {
    for (let k = 0; k < 3; k++) s[o + k] = a.pos[k] + (b.pos[k] - a.pos[k]) * t;
    this.qa.fromArray(a.quat).slerp(this.qb.fromArray(b.quat), t);
    s[o + 3] = this.qa.x; s[o + 4] = this.qa.y; s[o + 5] = this.qa.z; s[o + 6] = this.qa.w;
    for (let i = 0; i < WHEELS; i++) {
      const w = o + 7 + i * PER_WHEEL;
      const wa = a.wheels[i], wb = b.wheels[i];
      for (let k = 0; k < 3; k++) s[w + k] = wa.pos[k] + (wb.pos[k] - wa.pos[k]) * t;
      splitSpin(wa.quat, this.swingA);
      splitSpin(wb.quat, this.swingB);
      this.swingA.slerp(this.swingB, t);
      s[w + 3] = this.swingA.x; s[w + 4] = this.swingA.y; s[w + 5] = this.swingA.z; s[w + 6] = this.swingA.w;
      // Rolhoek klein houden (Float32-precisie): modulo SPIN_MOD (een veelvoud van 2π).
      s[w + 7] = (this.spinPrev[i] + (this.spinCurr[i] - this.spinPrev[i]) * t) % SPIN_MOD;
    }
  }

  /** DRS-stand van de laatst genomen sample bijwerken (de physics houdt hem bij, niet de state). */
  setDrs(drs: number) {
    if (this.count) this.buf[this.count * STRIDE - 1] = drs;
  }
}

// ---------------------------------------------------------------------------------------------
// Opslag
// ---------------------------------------------------------------------------------------------

const storeKey = (circuitId: string) => `overtake.ghost.${circuitId}`;

export function loadGhost(circuitId: string): GhostLap | null {
  try {
    const s = JSON.parse(localStorage.getItem(storeKey(circuitId)) ?? 'null') as { v?: number; time?: number; data?: string } | null;
    if (!s || s.v !== VERSION || typeof s.time !== 'number' || typeof s.data !== 'string') return null;
    const bin = atob(s.data);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const samples = new Float32Array(bytes.buffer, 0, Math.floor(bytes.length / 4));
    return samples.length >= 2 * STRIDE ? { time: s.time, samples } : null;
  } catch {
    return null;
  }
}

export function saveGhost(circuitId: string, lap: GhostLap) {
  const bytes = new Uint8Array(lap.samples.buffer, lap.samples.byteOffset, lap.samples.byteLength);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  try {
    localStorage.setItem(storeKey(circuitId), JSON.stringify({ v: VERSION, time: lap.time, data: btoa(bin) }));
  } catch (err) {
    console.warn('[overtake] ghost bewaren mislukt (opslag vol?), alleen voor deze sessie:', err);
  }
}

// ---------------------------------------------------------------------------------------------
// Weergave
// ---------------------------------------------------------------------------------------------

export interface GhostCarOptions {
  /**
   * Gewone, dichte auto (andere spelers online): eigen kopieën van de materialen (eigen remlichten),
   * met interieur, zonder vervagen. Standaard: doorzichtige ghost.
   */
  opaque?: boolean;
}

/**
 * Doorzichtige kopie van de auto. Geometrie wordt gedeeld met de echte auto; elk materiaal wordt
 * één keer gekloond als doorzichtige versie (zelfde kleuren en texturen), plus een diepte-pass ervoor (alleen diepte, geen kleur), zodat je alleen de
 * buitenkant ziet en niet alle onderdelen door elkaar heen. Geen botsing, geen interieur.
 */
export class GhostCar {
  readonly root: Group;
  private readonly pivots: Object3D[];
  private readonly uprights: Object3D[];
  private readonly spinners: Object3D[];
  private readonly drsFlap: Object3D | null;
  /** Gekloonde materialen met hun eigen dekking (glas was al doorzichtig). */
  private readonly materials: { mat: Material; base: number }[] = [];
  private opacity = -1;
  private readonly depthMaterial: MeshBasicMaterial;
  private readonly qa = new Quaternion();
  private readonly qb = new Quaternion();
  private readonly va = new Vector3();
  private readonly vb = new Vector3();

  private readonly opaque: boolean;

  constructor(source: CarVisual, options: GhostCarOptions = {}) {
    this.opaque = !!options.opaque;
    this.root = source.root.clone(true);
    this.root.name = this.opaque ? 'remoteCar' : 'ghost';
    this.depthMaterial = new MeshBasicMaterial({ colorWrite: false, depthWrite: true, transparent: true });
    this.depthMaterial.name = 'ghostDepth';

    // Lampen en schaduwvorm van de echte auto horen er nooit bij (de schaduwkaart volgt alleen de eigen auto); het interieur alleen bij een dichte auto.
    const drop: Object3D[] = [];
    this.root.traverse((o) => {
      if ((o as { isLight?: boolean }).isLight || o.name === SHADOW_MESH) drop.push(o);
      else if (!this.opaque && o.name === 'interior') drop.push(o);
    });
    drop.forEach((o) => o.removeFromParent());
    const meshes: Mesh[] = [];
    this.root.traverse((o) => (o as Mesh).isMesh && meshes.push(o as Mesh));
    const clones = new Map<Material, Material>();
    if (this.opaque) {
      // Eigen kopie per materiaal (zelfde naam, zodat de remlichten te vinden zijn), verder ongewijzigd.
      const own = (orig: Material) => {
        let c = clones.get(orig);
        if (!c) clones.set(orig, (c = orig.clone()));
        return c;
      };
      for (const m of meshes) m.material = Array.isArray(m.material) ? m.material.map(own) : own(m.material);
      for (const c of clones.values()) this.materials.push({ mat: c, base: 1 });
    }
    const ghostly = (orig: Material) => {
      let c = clones.get(orig);
      if (!c) {
        c = orig.clone();
        c.name = `${orig.name}_ghost`;
        const phys = c as MeshPhysicalMaterial;
        if (phys.transmission) phys.transmission = 0; // doorzichtig via opacity, niet via transmissie
        this.materials.push({ mat: c, base: orig.transparent ? orig.opacity : 1 });
        c.transparent = true;
        c.depthWrite = false;
        c.depthFunc = LessEqualDepth;
        clones.set(orig, c);
      }
      return c;
    };
    for (const m of this.opaque ? [] : meshes) {
      const n = Array.isArray(m.material) ? m.material.length : 0;
      const pick = (mat: Material) => (n ? Array(n).fill(mat) : mat);
      m.material = Array.isArray(m.material) ? m.material.map(ghostly) : ghostly(m.material);
      m.renderOrder = 2;
      const depth = new Mesh(m.geometry, pick(this.depthMaterial));
      depth.name = `${m.name}_ghostDepth`;
      depth.renderOrder = 1;
      m.add(depth);
    }

    const byName = (name: string) => this.root.getObjectByName(name) ?? null;
    this.pivots = source.wheelLayout.map((w) => byName(`wheel_${w.name}`)!);
    this.uprights = source.wheelLayout.map((w) => byName(`upright_${w.name}`)!);
    this.spinners = source.wheelLayout.map((w) => byName(`discSpin_${w.name}`)!);
    this.drsFlap = source.drsFlap ? byName(source.drsFlap.name) : null;
    this.root.visible = false;
  }

  /** Zet de ghost op tijd `t` (s) in de ronde; verbergt hem buiten de opname. `near` = afstand tot je eigen auto voor het vervagen. */
  show(lap: GhostLap | null, t: number | null, player: Vector3) {
    if (!lap || t === null || t < 0 || t > lap.time) {
      this.root.visible = false;
      return;
    }
    const s = lap.samples;
    const n = s.length / STRIDE;
    const f = Math.min(t * RATE, n - 1);
    const i0 = Math.min(Math.floor(f), n - 2);
    const a = i0 * STRIDE;
    this.pose(s, a, s, a + STRIDE, f - i0);
    this.fade(player);
  }

  /**
   * Auto tussen twee samples zetten: sample A op offset `a` in `sa`, sample B op `b` in `sb`,
   * `u` = 0 (A) .. 1 (B). Ook voor andere spelers (net/remoteCars.ts).
   */
  pose(sa: Float32Array, a: number, sb: Float32Array, b: number, u: number) {
    const s = sa;
    this.root.position.set(s[a], s[a + 1], s[a + 2]).lerp(this.va.set(sb[b], sb[b + 1], sb[b + 2]), u);
    this.root.quaternion.set(s[a + 3], s[a + 4], s[a + 5], s[a + 6]).slerp(this.qb.set(sb[b + 3], sb[b + 4], sb[b + 5], sb[b + 6]), u);

    for (let i = 0; i < WHEELS; i++) {
      const wa = a + 7 + i * PER_WHEEL, wb = b + 7 + i * PER_WHEEL;
      const pivot = this.pivots[i];
      if (!pivot) continue;
      pivot.position.set(s[wa], s[wa + 1], s[wa + 2]).lerp(this.vb.set(sb[wb], sb[wb + 1], sb[wb + 2]), u);
      const swing = this.qa.set(s[wa + 3], s[wa + 4], s[wa + 5], s[wa + 6]).slerp(this.qb.set(sb[wb + 3], sb[wb + 4], sb[wb + 5], sb[wb + 6]), u);
      // Tussen twee samples draait een wiel tot ~15 rad (dus niet binnen ±π terugbrengen); alleen
      // over de grens van SPIN_MOD heen springt het getal.
      let d = sb[wb + 7] - s[wa + 7];
      if (Math.abs(d) > SPIN_MOD / 2) d -= Math.sign(d) * SPIN_MOD;
      const spin = s[wa + 7] + d * u;
      pivot.quaternion.copy(swing).multiply(qTmp.setFromAxisAngle(X, spin));
      // Remklauw/-schijf zoals in Car.render: sturen zonder rollen, schijf rolt mee.
      const upright = this.uprights[i];
      upright.position.copy(pivot.position);
      upright.quaternion.setFromUnitVectors(X, this.vb.copy(X).applyQuaternion(pivot.quaternion));
      this.spinners[i].quaternion.copy(upright.quaternion).invert().multiply(pivot.quaternion);
    }
    if (this.drsFlap) {
      const drs = s[a + STRIDE - 1] + (sb[b + STRIDE - 1] - s[a + STRIDE - 1]) * u;
      this.drsFlap.rotation.x = (DRS.openAngleDeg * Math.PI / 180) * drs;
    }
    if (this.opaque) this.root.visible = true;
  }

  /** Dicht bij je eigen auto vervagen (alleen de doorzichtige ghost). */
  private fade(player: Vector3) {
    const pos = this.root.position;
    // Dicht bij je eigen auto vervagen (anders zit hij in beeld of in je auto).
    const dist = pos.distanceTo(player);
    const k = Math.min(1, Math.max(0, (dist - LOOK.fadeNear) / (LOOK.fadeFar - LOOK.fadeNear)));
    const opacity = LOOK.opacity * k * k * (3 - 2 * k);
    if (Math.abs(opacity - this.opacity) > 1e-3) {
      this.opacity = opacity;
      for (const { mat, base } of this.materials) mat.opacity = base * opacity;
    }
    this.root.visible = opacity > 0.01;
  }

  hide() {
    this.root.visible = false;
  }

  dispose() {
    this.root.removeFromParent();
    for (const { mat } of this.materials) mat.dispose();
    this.depthMaterial.dispose();
  }
}
