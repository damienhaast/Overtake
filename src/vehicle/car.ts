import { Quaternion, Vector3 } from 'three/webgpu';
import type { CarVisual } from '../render/carModel';
import type { DriverCommand, VehiclePhysics, VehicleState } from '../physics/vehicle';
import type { DriverInput } from '../input/input';
import { DIFFERENTIAL, DRIVER_AIDS, DRS, PHYSICS_HZ, REVERSE, STEERING, TIRES } from '../config';

function cloneState(s: VehicleState): VehicleState {
  return structuredClone(s);
}

/**
 * Verbindt de physics (VehiclePhysics) met de visuals (CarVisual):
 *  - vertaalt speler-input naar een DriverCommand (rijhulpen, snelheidsafhankelijk sturen)
 *  - bewaart vorige/huidige physics-state en interpoleert die voor de render
 */
export class Car {
  readonly physics: VehiclePhysics;
  readonly visual: CarVisual;
  prev: VehicleState;
  curr: VehicleState;
  /** Geïnterpoleerde wereldpositie/rotatie van de body (voor camera en licht). */
  readonly renderPos = new Vector3();
  readonly renderQuat = new Quaternion();

  /** Huidige gasreductie door TC (1 = geen ingreep). */
  tcCut = 1;
  /** Remdruk per wiel na ABS (1 = geen ingreep). */
  readonly absScale = [1, 1, 1, 1];
  /** Grijpt TC / ABS op dit moment in? (voor trillingen/weergave) */
  tcActive = false;
  absActive = false;
  /** DRS gevraagd (X / kruisje); gaat vanzelf dicht bij remmen. */
  drsOpen = false;
  /** Stand van het stuurwiel (-1..1) na rate-limit en afvlakking. */
  steer = 0;
  private steerFiltered = 0;
  /** Hoe lang REM al bij stilstand wordt vastgehouden (s), zie pedalReverse. */
  private reverseHold = 0;
  private readonly drivenWheels =
    DIFFERENTIAL.drive === 'rwd' ? [2, 3] : DIFFERENTIAL.drive === 'fwd' ? [0, 1] : [0, 1, 2, 3];
  private static readonly X = new Vector3(1, 0, 0);
  private readonly qa = new Quaternion();
  private readonly qb = new Quaternion();
  private readonly va = new Vector3();
  private readonly vb = new Vector3();

  constructor(physics: VehiclePhysics, visual: CarVisual) {
    this.physics = physics;
    this.visual = visual;
    this.curr = physics.readState();
    this.prev = cloneState(this.curr);
  }

  get speedKmh() {
    return this.curr.forwardSpeed * 3.6;
  }

  /**
   * Schermknoppen hebben geen schakelknop: REM vasthouden bij stilstand zet hem in de achteruit. Dan is
   * REM gas achteruit en GAS de rem, tot hij stilstaat; daarna rijdt GAS weer vooruit. Eén keer per
   * physics-step aanroepen; geeft de input zoals de auto hem krijgt.
   */
  pedalReverse(input: DriverInput): DriverInput {
    const box = this.physics.gearbox;
    const v = this.curr.forwardSpeed;
    const still = Math.abs(v) < REVERSE.stillSpeed;
    if (box.gear === -1) {
      this.reverseHold = 0;
      if (input.throttle > 0.05 && v > -REVERSE.stillSpeed) box.requestShift(1);
      return { ...input, throttle: input.brake, brake: input.throttle };
    }
    this.reverseHold = still && input.brake > 0.3 && input.throttle < 0.05 ? this.reverseHold + 1 / PHYSICS_HZ : 0;
    if (this.reverseHold > REVERSE.holdTime) box.requestShift(-1);
    return input;
  }

  /** Wordt vóór iedere physics-step aangeroepen. */
  applyInput(input: DriverInput) {
    const v = this.curr.forwardSpeed;
    // Gas = gas en rem = rem, in elke versnelling. Achteruit rijden doe je door zelf R te kiezen.
    let throttle = input.throttle;
    let brake = input.brake;
    if (this.physics.gearbox.gear === -1) {
      // Achteruit: beperkt gas en een snelheidsbegrenzer (anders spint de korte achteruit-ratio de banden).
      const limiter = Math.max(0, Math.min(1, (REVERSE.maxSpeedKmh + v * 3.6) / 5));
      throttle *= REVERSE.throttleScale * limiter;
    }

    // Rijhulpen (de echte M4 DTM heeft geen TC/ABS; aan/uit met B en T).
    // Alleen wielen met grondcontact tellen mee: een los wiel (heuveltop, kerbstone) blokkeert of
    // spint meteen en zou anders de hele auto zijn rem/gas afnemen.
    const w = this.curr.wheels;
    const dt = 1 / PHYSICS_HZ;
    const ref = Math.max(Math.abs(v), DRIVER_AIDS.minRefSpeed);
    const driveDir = this.physics.gearbox.gear === -1 ? -1 : 1;
    const rollDir = v >= 0 ? 1 : -1;

    // TC vergelijkt de aangedreven wielen met de vrij rollende voorwielen (zoals echte TC): dat
    // klopt ook in bochten en op hellingen. Zonder voorwielcontact: de snelheid van de auto.
    const front = [0, 1].filter((i) => w[i].contact);
    const groundSpeed = front.length ? front.reduce((s, i) => s + w[i].surfaceSpeed, 0) / front.length : v;
    const driven = this.drivenWheels.filter((i) => w[i].contact);
    this.tcActive = false;
    if (DRIVER_AIDS.tractionControl && throttle > 0 && driven.length) {
      const slip = Math.max(...driven.map((i) => (w[i].surfaceSpeed - groundSpeed) * driveDir));
      const margin = DRIVER_AIDS.slipAllowance * Math.max(0, 1 - Math.abs(groundSpeed) / DRIVER_AIDS.slipAllowanceFadeSpeed);
      const allowed = DRIVER_AIDS.tcTargetSlip * Math.abs(groundSpeed) + margin;
      // Wegglijden van de aangedreven as (slip angle, graden; Jolt geeft radialen 0..π).
      const angle = Math.max(...driven.map((i) => {
        const d = (Math.abs(w[i].latSlip) * 180) / Math.PI;
        return d > 90 ? 180 - d : d;
      }));
      const peak = DIFFERENTIAL.drive === 'fwd' ? TIRES.latPeakAngle : TIRES.rearLatPeakAngle;
      const slide = Math.abs(v) > 5 && DRIVER_AIDS.tcSlipAngleFactor > 0
        ? ((angle - peak * DRIVER_AIDS.tcSlipAngleFactor) / peak) * DRIVER_AIDS.tcSlipAngleGain
        : 0;
      const excess = Math.max((slip - allowed) / ref, slide / DRIVER_AIDS.tcGain);
      const want = excess > 0 ? Math.max(0.05, 1 - excess * DRIVER_AIDS.tcGain) : 1;
      this.tcCut += (want - this.tcCut) * (1 - Math.exp(-dt / (want < this.tcCut ? 0.02 : 0.04)));
      throttle *= this.tcCut;
      this.tcActive = this.tcCut < 0.97;
    } else this.tcCut = 1;

    // ABS per wiel: alleen het wiel dat blokkeert krijgt minder remdruk.
    this.absActive = false;
    const absOn = DRIVER_AIDS.abs && brake > 0 && Math.abs(v) > DRIVER_AIDS.absMinSpeed;
    for (let i = 0; i < 4; i++) {
      if (!absOn) {
        this.absScale[i] = 1;
        continue;
      }
      if (!w[i].contact) continue; // in de lucht: klepstand vasthouden
      const lock = (v - w[i].surfaceSpeed) * rollDir; // >0 = wiel draait trager dan de grond
      const allowed = DRIVER_AIDS.absTargetSlip * Math.abs(v) + DRIVER_AIDS.absSlipAllowance;
      const excess = (lock - allowed) / ref;
      const want = excess > 0 ? Math.max(0.1, 1 - excess * DRIVER_AIDS.absGain) : 1;
      const tau = want < this.absScale[i] ? DRIVER_AIDS.absReleaseTime : DRIVER_AIDS.absApplyTime;
      this.absScale[i] += (want - this.absScale[i]) * (1 - Math.exp(-dt / tau));
      if (this.absScale[i] < 0.95) this.absActive = true;
    }

    // DRS: dicht bij remmen; de vleugel beweegt in DRS.moveTime open/dicht.
    if (brake > 0.05) this.drsOpen = false;
    const drsStep = dt / DRS.moveTime;
    const p = this.physics;
    p.drs = Math.max(0, Math.min(1, p.drs + (this.drsOpen ? drsStep : -drsStep)));

    // Snelheidsafhankelijk sturen: de uitslag gaat tot waar de voorbanden hun maximale grip halen.
    const limitDeg = STEERING.limitBase + STEERING.limitSpeedTerm / Math.max(1, v * v);
    const factor = Math.min(1, (limitDeg * Math.PI) / 180 / STEERING.maxSteerAngle);
    // Stuurwiel: korte afvlakking en een maximale draaisnelheid.
    this.steerFiltered += (input.steer - this.steerFiltered) * (1 - Math.exp(-dt / STEERING.smoothing));
    // Richting het midden (of erdoor) mag sneller dan weg van het midden.
    const toCenter = Math.abs(this.steerFiltered) < Math.abs(this.steer) || this.steerFiltered * this.steer < 0;
    const maxStep = (toCenter ? STEERING.returnRate : STEERING.maxRate) * dt;
    this.steer += Math.max(-maxStep, Math.min(maxStep, this.steerFiltered - this.steer));
    // Jolt: right = +1 is naar rechts sturen
    const right = this.steer * factor;

    // Motorremkoppel-regeling (zoals MSR bij ABS-auto's): blokkeert een aangedreven wiel ondanks
    // ABS, dan is het de motorrem (bv. na terugschakelen) → koppeling los.
    const declutch = absOn && this.drivenWheels.some((i) => this.absScale[i] < 0.6);
    const cmd: DriverCommand = {
      throttle,
      right,
      brake,
      handBrake: input.handbrake,
      brakeScale: this.absScale,
      declutch,
    };
    this.physics.setDriverCommand(cmd);
  }

  /** Na iedere physics-step: schuif de state door. */
  capture() {
    const tmp = this.prev;
    this.prev = this.curr;
    this.curr = this.physics.readState(tmp);
  }

  /** Snap (zonder interpolatie), bv. na een reset. */
  snap() {
    this.steer = this.steerFiltered = 0;
    this.reverseHold = 0;
    this.drsOpen = false;
    this.curr = this.physics.readState(this.curr);
    this.prev = cloneState(this.curr);
  }

  /** Interpoleer tussen de laatste twee physics-states (alpha ∈ [0,1]) en zet de visuals. */
  render(alpha: number) {
    const a = this.prev, b = this.curr;
    this.renderPos.fromArray(a.pos).lerp(this.vb.fromArray(b.pos), alpha);
    this.renderQuat.fromArray(a.quat).slerp(this.qb.fromArray(b.quat), alpha);
    this.visual.root.position.copy(this.renderPos);
    this.visual.root.quaternion.copy(this.renderQuat);

    for (let i = 0; i < this.visual.wheelPivots.length; i++) {
      const pivot = this.visual.wheelPivots[i];
      const wa = a.wheels[i], wb = b.wheels[i];
      pivot.position.copy(this.va.fromArray(wa.pos).lerp(this.vb.fromArray(wb.pos), alpha));
      this.qa.fromArray(wa.quat);
      this.qb.fromArray(wb.quat);
      pivot.quaternion.slerpQuaternions(this.qa, this.qb, alpha);
      // Remklauw en -schijf veren en sturen mee met het wiel; alleen de schijf draait ook rond.
      // Wieldraaiing = sturen × rollen. Sturen = de draaiing van X naar de as van het wiel (die
      // verandert niet door het rollen); de schijf krijgt daarbovenop het rollen.
      const upright = this.visual.uprights[i];
      upright.position.copy(pivot.position);
      upright.quaternion.setFromUnitVectors(Car.X, this.va.copy(Car.X).applyQuaternion(pivot.quaternion));
      this.qa.copy(upright.quaternion).invert();
      this.visual.discSpinners[i].quaternion.multiplyQuaternions(this.qa, pivot.quaternion);
    }
    if (this.visual.drsFlap) this.visual.drsFlap.rotation.x = (DRS.openAngleDeg * Math.PI / 180) * this.physics.drs;
  }
}
