import { Vector3, type PerspectiveCamera, type Quaternion } from 'three/webgpu';

export interface ChaseTarget {
  position: Vector3;
  quaternion: Quaternion;
  /** m/s, wereld-space */
  velocity: Vector3;
}

/** Kijk-input van de controller/het toetsenbord (zie InputManager.look). */
export interface LookInput {
  /** Rechter joystick: x -1 links..1 rechts, y -1 omhoog..1 omlaag (al met deadzone). */
  x: number;
  y: number;
  /** Achteruitkijken (C / R3). */
  back: boolean;
}

/**
 * Third-person volgcamera in de stijl van Forza Horizon / The Crew:
 *  - De camera hangt aan een "boom" achter de auto. De draaiing van die boom loopt met een
 *    kritisch gedempte veer achter de auto aan: insturen = je ziet de auto even draaien en de
 *    zijkant komen, daarna schuift de camera er weer recht achter.
 *  - Hij volgt de rijrichting (snelheidsvector) meer dan de neus: in een drift of slide staat de auto
 *    schuin in beeld, zoals in die spellen.
 *  - Elastisch: bij gas geven rekt de boom iets uit (camera blijft achter), bij remmen komt hij
 *    dichterbij; op snelheid iets verder weg en een wat wijdere kijkhoek (gevoel van vaart).
 *  - Hoogte volgt heuvels en dalen met wat vertraging, de horizon blijft recht (geen rollen).
 *  - Rechtermuisknop slepen / rechter stick = om de auto heen kijken; na loslaten zacht terug.
 */
const FOLLOW = {
  /** Afstand achter en hoogte boven de auto (m), stilstaand. */
  distance: 5.2,
  height: 2.0,
  /** Kijkpunt: zoveel boven en vóór het midden van de auto (m). Auto in het onderste derde. */
  lookHeight: 0.8,
  lookAhead: 2.5,
  /** Op topsnelheid (speedRef): zoveel verder weg en hoger (m), en de kijkhoek (graden). */
  speedRef: 80,
  speedDistance: 0.15,
  speedHeight: 0.15,
  fovMin: 60,
  fovMax: 70,
  /** Draaien van de boom: eigenfrequentie (rad/s). Lager = meer naijlen in de bocht. */
  yawOmega: 5.5,
  /** Hoeveel de camera naar de rijrichting kijkt i.p.v. de neus (0..1), vanaf driftFrom m/s. */
  velocityFollow: 0.6,
  driftFrom: 4,
  /** Gas/remmen: boom rekt uit/krimpt per m/s² lengteversnelling (m), met grenzen. */
  stretchPerAccel: 0.05,
  stretchMax: 0.2,
  squashMax: 0.6,
  /** Afstand/hoogte veren mee met deze eigenfrequentie (rad/s): elastisch, geen schokken. */
  boomOmega: 6,
  /** Bocht: camera schuift iets naar buiten (m per m/s² dwarsversnelling, grens). */
  sidePerAccel: 0.02,
  sideMax: 0.35,
  /** Hoogte volgt de auto (heuvels, dalen) met deze veer (rad/s), max zoveel naijlen (m). */
  heightOmega: 10,
  heightLagMax: 0.06,
  /** Helling van de baan (bergop/bergaf): de boom volgt de helling voor dit deel (0..1), zodat de
   *  camera bergop niet in de baan achter je zakt en bergaf niet over de weg heen kijkt. De helling
   *  komt uit de rijrichting (stabieler dan de neus, die met de vering meeknikt) en veert mee. */
  gradeFollow: 0.35,
  gradeOmega: 4,
  gradeMax: 0.3,
  /** Nooit lager dan zoveel boven de (geschatte) baan achter de auto (m). */
  minClearance: 0.6,
  /** Afvlakking van de gemeten versnelling (s). */
  accelSmooth: 0.25,
};

/** Om de auto heen kijken (rechtermuisknop slepen / rechter stick). */
const ORBIT = {
  sensitivity: 0.0045,
  stickYawSpeed: 2.6,
  stickPitchSpeed: 1.4,
  minElevation: 0.03,
  maxElevation: 1.2,
  smoothOmega: 9,
  returnDelay: 0.5,
  returnRate: 2.2,
};

export class CameraRig {
  private readonly camera: PerspectiveCamera;
  private readonly fwd = new Vector3();
  private readonly left = new Vector3();
  private readonly prevVel = new Vector3();
  private readonly look = new Vector3();
  private initialized = false;
  /** Uit = muis/stick draaien de camera niet (bv. tijdens de vrije camera). */
  lookEnabled = true;

  // Veren: koers van de boom, lengte, zijwaarts, hoogte van het draaipunt, kijkhoek
  private yaw = 0;
  private yawV = 0;
  private boom = FOLLOW.distance;
  private boomV = 0;
  private side = 0;
  private sideV = 0;
  private baseY = 0;
  private baseYV = 0;
  private fov = FOLLOW.fovMin;
  /** Afgevlakte helling (dy/dx) van de baan in de rijrichting. */
  private grade = 0;
  private gradeV = 0;
  private aLong = 0;
  private aLat = 0;

  // Rondkijken
  private orbitYawT = 0;
  private orbitPitchT = 0;
  private orbitYaw = 0;
  private orbitYawV = 0;
  private orbitPitch = 0;
  private orbitPitchV = 0;
  private dragging = false;
  private sinceLook = Infinity;
  private readonly listeners = new AbortController();

  constructor(camera: PerspectiveCamera, dom: HTMLElement) {
    this.camera = camera;
    const { signal } = this.listeners;
    dom.addEventListener('contextmenu', (e) => e.preventDefault(), { signal });
    let pointer = -1;
    let lastX = 0, lastY = 0;
    dom.addEventListener('pointerdown', (e) => {
      if (!this.lookEnabled || e.button !== 2 || pointer !== -1) return;
      pointer = e.pointerId;
      lastX = e.clientX;
      lastY = e.clientY;
      this.dragging = true;
      dom.setPointerCapture(e.pointerId);
    }, { signal });
    dom.addEventListener('pointermove', (e) => {
      if (!this.dragging || e.pointerId !== pointer) return;
      const k = ORBIT.sensitivity;
      this.orbitYawT = wrapAngle(this.orbitYawT - (e.clientX - lastX) * k);
      this.orbitPitchT = this.clampPitch(this.orbitPitchT + (e.clientY - lastY) * k);
      lastX = e.clientX;
      lastY = e.clientY;
    }, { signal });
    const stop = (e: PointerEvent) => {
      if (e.pointerId !== pointer) return;
      pointer = -1;
      this.dragging = false;
      this.sinceLook = 0;
      if (dom.hasPointerCapture(e.pointerId)) dom.releasePointerCapture(e.pointerId);
    };
    dom.addEventListener('pointerup', stop, { signal });
    dom.addEventListener('pointercancel', stop, { signal });
    window.addEventListener('blur', () => { this.dragging = false; pointer = -1; }, { signal });
  }

  dispose() {
    this.listeners.abort();
  }

  /** Direct achter de auto plaatsen (bv. na een reset). */
  snap(target: ChaseTarget) {
    this.initialized = false;
    this.orbitYawT = this.orbitPitchT = this.orbitYaw = this.orbitPitch = 0;
    this.orbitYawV = this.orbitPitchV = 0;
    this.dragging = false;
    this.update(target, 0);
  }

  update(target: ChaseTarget, dt: number, input?: LookInput) {
    const back = !!input?.back;
    const F = FOLLOW;
    const cam = this.camera;
    const v = target.velocity;
    this.fwd.set(0, 0, 1).applyQuaternion(target.quaternion);
    this.fwd.y = 0;
    this.fwd.normalize();
    this.left.set(this.fwd.z, 0, -this.fwd.x); // +X van de auto = links

    // ---- Gewenste koers: neus, bij snelheid naar de rijrichting (drift zichtbaar) ----
    const noseYaw = Math.atan2(this.fwd.x, this.fwd.z);
    const flatSpeed = Math.hypot(v.x, v.z);
    const fwdSpeed = v.x * this.fwd.x + v.z * this.fwd.z;
    // Achteruit rijden: de camera blijft achter de neus (draait niet om).
    let wantYaw = noseYaw;
    if (flatSpeed > F.driftFrom && fwdSpeed > 0) {
      const w = Math.min(1, (flatSpeed - F.driftFrom) / 8) * F.velocityFollow;
      wantYaw += wrapAngle(Math.atan2(v.x, v.z) - noseYaw) * w;
    }

    // ---- Doelen voor afstand, hoogte en kijkhoek (snelheid + gas/remmen) ----
    const s = Math.min(1, Math.max(0, fwdSpeed) / F.speedRef);
    const wantY = target.position.y;
    // helling: uit de snelheid (bij snelheid), anders uit de neus van de auto
    const fwd3y = this.look.set(0, 0, 1).applyQuaternion(target.quaternion).y;
    const rawGrade = flatSpeed > 3 ? v.y / flatSpeed : fwd3y / Math.max(0.2, Math.sqrt(1 - fwd3y * fwd3y));
    const wantGrade = clamp(rawGrade, -F.gradeMax, F.gradeMax);

    if (!this.initialized || dt <= 0) {
      this.yaw = wantYaw;
      this.yawV = 0;
      this.boom = F.distance + F.speedDistance * s;
      this.boomV = 0;
      this.side = this.sideV = 0;
      this.baseY = wantY;
      this.baseYV = 0;
      this.fov = F.fovMin + (F.fovMax - F.fovMin) * s * s;
      this.grade = wantGrade;
      this.gradeV = 0;
      this.aLong = this.aLat = 0;
      this.prevVel.copy(v);
      this.initialized = true;
    } else {
      const ax = (v.x - this.prevVel.x) / dt, az = (v.z - this.prevVel.z) / dt;
      this.prevVel.copy(v);
      const ka = 1 - Math.exp(-dt / F.accelSmooth);
      this.aLong += (clamp(ax * this.fwd.x + az * this.fwd.z, -40, 40) - this.aLong) * ka;
      this.aLat += (clamp(ax * this.left.x + az * this.left.z, -40, 40) - this.aLat) * ka;

      const stretch = clamp(this.aLong * F.stretchPerAccel, -F.squashMax, F.stretchMax);
      const wantBoom = F.distance + F.speedDistance * s + stretch;
      const wantSide = clamp(-this.aLat * F.sidePerAccel, -F.sideMax, F.sideMax);

      const n = Math.max(1, Math.ceil(dt / (1 / 120)));
      const h = dt / n;
      for (let i = 0; i < n; i++) {
        this.yawV += spring(wrapAngle(wantYaw - this.yaw), this.yawV, F.yawOmega) * h;
        this.yaw = wrapAngle(this.yaw + this.yawV * h);
        this.boomV += spring(wantBoom - this.boom, this.boomV, F.boomOmega) * h;
        this.boom += this.boomV * h;
        this.sideV += spring(wantSide - this.side, this.sideV, F.boomOmega) * h;
        this.side += this.sideV * h;
        this.baseYV += spring(wantY - this.baseY, this.baseYV, F.heightOmega) * h;
        this.baseY += this.baseYV * h;
        this.gradeV += spring(wantGrade - this.grade, this.gradeV, F.gradeOmega) * h;
        this.grade += this.gradeV * h;
        const lag = this.baseY - wantY;
        if (Math.abs(lag) > F.heightLagMax) {
          this.baseY = wantY + Math.sign(lag) * F.heightLagMax;
          this.baseYV = 0;
        }
      }
      const wantFov = F.fovMin + (F.fovMax - F.fovMin) * s * s;
      this.fov += (wantFov - this.fov) * (1 - Math.exp(-2 * dt));
    }
    this.updateOrbit(dt, input);

    // ---- Camera op de boom: achter de auto (koers + rondkijkhoek), op hoogte ----
    const height = F.height + F.speedHeight * s;
    const r = Math.hypot(this.boom, height);
    const elev = clamp(Math.atan2(height, this.boom) + this.orbitPitch, ORBIT.minElevation, ORBIT.maxElevation);
    const yaw = this.yaw + this.orbitYaw + (back ? Math.PI : 0);
    const sx = Math.sin(yaw), sz = Math.cos(yaw);
    // het draaipunt volgt de auto horizontaal direct, verticaal met de veer (baseY)
    const px = target.position.x, pz = target.position.z;
    cam.position.set(
      px - sx * Math.cos(elev) * r + sz * this.side,
      this.baseY + Math.sin(elev) * r - this.grade * F.gradeFollow * Math.cos(elev) * r,
      pz - sz * Math.cos(elev) * r - sx * this.side,
    );
    // nooit onder de auto zakken (heuveltop, steile afdaling)
    const roadBehind = target.position.y - this.grade * Math.cos(elev) * r;
    cam.position.y = Math.max(cam.position.y, roadBehind + F.minClearance, target.position.y + 0.4);

    // Kijkpunt: net boven en iets vóór de auto, in de richting van de boom.
    const ahead = F.lookAhead * Math.max(0, Math.cos(this.orbitYaw)) * (back ? 0 : 1);
    this.look.set(px + sx * ahead, this.baseY + F.lookHeight + this.grade * F.gradeFollow * ahead, pz + sz * ahead);
    cam.lookAt(this.look);
    if (Math.abs(cam.fov - this.fov) > 0.01) {
      cam.fov = this.fov;
      cam.updateProjectionMatrix();
    }
  }

  /** Rondkijkhoek: muis of stick, zacht afgevlakt; na loslaten even blijven en dan terug. */
  private updateOrbit(dt: number, input?: LookInput) {
    if (dt <= 0) return;
    if (this.lookEnabled && input && (input.x || input.y)) {
      this.orbitYawT = wrapAngle(this.orbitYawT - input.x * ORBIT.stickYawSpeed * dt);
      this.orbitPitchT = this.clampPitch(this.orbitPitchT + input.y * ORBIT.stickPitchSpeed * dt);
      this.sinceLook = 0;
    } else if (this.dragging) {
      this.sinceLook = 0;
    } else {
      this.sinceLook += dt;
      if (this.sinceLook > ORBIT.returnDelay) {
        const k = 1 - Math.exp(-ORBIT.returnRate * dt);
        this.orbitYawT = wrapAngle(this.orbitYawT) * (1 - k);
        this.orbitPitchT *= 1 - k;
      }
    }
    const n = Math.max(1, Math.ceil(dt / (1 / 120)));
    const h = dt / n;
    for (let i = 0; i < n; i++) {
      this.orbitYawV += spring(wrapAngle(this.orbitYawT - this.orbitYaw), this.orbitYawV, ORBIT.smoothOmega) * h;
      this.orbitYaw = wrapAngle(this.orbitYaw + this.orbitYawV * h);
      this.orbitPitchV += spring(this.orbitPitchT - this.orbitPitch, this.orbitPitchV, ORBIT.smoothOmega) * h;
      this.orbitPitch += this.orbitPitchV * h;
    }
  }

  private clampPitch(p: number) {
    const base = Math.atan2(FOLLOW.height, FOLLOW.distance);
    return clamp(p, ORBIT.minElevation - base, ORBIT.maxElevation - base);
  }
}

/** Versnelling van een kritisch gedempte veer (afwijking x, snelheid v, eigenfrequentie w). */
function spring(x: number, v: number, w: number) {
  return w * w * x - 2 * w * v;
}

function clamp(v: number, lo: number, hi: number) {
  return Math.min(hi, Math.max(lo, v));
}

/** Hoek naar (-π, π]. */
function wrapAngle(a: number) {
  return Math.atan2(Math.sin(a), Math.cos(a));
}
