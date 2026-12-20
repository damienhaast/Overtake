import type { JoltModule, PhysicsWorld } from './world';
import { LAYER_MOVING, LAYER_WHEELS } from './world';
import { CombinedSlipTire, fillLateralCurve, fillLongitudinalCurve, type TireParams } from './tires';
import { Gearbox } from './gearbox';
import { freeRevStep } from './engineModel';
import type { WheelLayout } from '../vehicle/layout';
import {
  AERO,
  BRAKES,
  DRS,
  CENTER_OF_MASS,
  COLLISION_BOXES,
  DIFFERENTIAL,
  ENGINE,
  STEERING,
  SUSPENSION,
  TIRES,
  TRANSMISSION,
  VEHICLE_MASS,
} from '../config';

/** Plain-data snapshot van de auto na een physics-step (geschikt om later via postMessage te sturen). */
export interface WheelState {
  /** Lokale transform t.o.v. de body (incl. vering, sturen, rotatie). */
  pos: [number, number, number];
  quat: [number, number, number, number];
  contact: boolean;
  contactPoint: [number, number, number];
  /** Ophangpunt in body-space (voor debug-rays). */
  attach: [number, number, number];
  suspensionLength: number;
  /** + = doorspinnen, - = blokkeren. */
  longSlip: number;
  latSlip: number;
  /** Omtreksnelheid van het wiel (rad/s × straal), m/s. Positief = vooruit rollen. */
  surfaceSpeed: number;
  /** Wrijvingscoëfficiënt van de ondergrond onder het wiel (1 = referentie-asfalt). */
  surface: number;
  /** Verticale wiellast uit de vering (N). */
  load: number;
  /** Bandkracht langs (+ = aandrijven) en dwars (N), uit de constraint-impulsen. */
  longForce: number;
  latForce: number;
  /** Stuurhoek van het wiel (rad). */
  steerAngle: number;
  /** Wieltoerental (rad/s). */
  angularVelocity: number;
  /** Vering zit tegen de aanslag. */
  bottomedOut: boolean;
}

export interface VehicleState {
  pos: [number, number, number];
  quat: [number, number, number, number];
  /** Lineaire snelheid in wereld-space (m/s). */
  vel: [number, number, number];
  forwardSpeed: number; // m/s, positief = vooruit
  rpm: number;
  gear: number;
  /** Gas dat werkelijk naar de motor gaat (0..1), na schakel- en begrenzeronderbreking. */
  throttle: number;
  /** Hoeksnelheid in wereld-space (rad/s). */
  angVel: [number, number, number];
  /** Koppeling 0 (open) .. 1 (dicht). */
  clutch: number;
  /** Motorkoppel bij het huidige toerental en gas (Nm). */
  engineTorque: number;
  /** Overbrenging van de huidige versnelling (excl. eindoverbrenging). */
  gearRatio: number;
  wheels: WheelState[];
}

/** Ruwe stuurinvoer zoals de controller hem verwacht. */
export interface DriverCommand {
  /** Gas 0..1. De rijrichting volgt uit de gekozen versnelling (R/N/1..). */
  throttle: number;
  right: number; // -1..1
  brake: number; // 0..1
  handBrake: number; // 0..1
  /** Per wiel 0..1: deel van de remdruk dat doorkomt (ABS). Ontbreekt = 1. */
  brakeScale?: number[];
  /** Koppeling open houden (motorremkoppel-regeling bij ABS-ingreep op de aangedreven wielen). */
  declutch?: boolean;
}

export interface VehicleTuning {
  mass: number;
  frequencyFront: number;
  frequencyRear: number;
  damping: number;
  antiRollFront: number;
  antiRollRear: number;
  maxTorque: number;
  tires: TireParams;
  dragArea: number;
  downforceArea: number;
}

type J = JoltModule;

export class VehiclePhysics {
  readonly tuning: VehicleTuning;
  /** Positie/maat per wiel (dezelfde lay-out als de visuals). */
  readonly layout: WheelLayout[];

  private readonly J: J;
  private readonly world: PhysicsWorld;
  private body!: InstanceType<J['Body']>;
  private bodyId!: InstanceType<J['BodyID']>;
  /** Botsvorm van de auto (ook gebruikt voor de auto's van andere spelers). */
  shape!: InstanceType<J['Shape']>;
  private constraint!: InstanceType<J['VehicleConstraint']>;
  private controller!: InstanceType<J['WheeledVehicleController']>;
  private stepListener!: InstanceType<J['VehicleConstraintStepListener']>;
  private callbacks!: InstanceType<J['VehicleConstraintCallbacksJS']>;
  private tireCallbacks!: InstanceType<J['WheeledVehicleControllerCallbacksJS']>;
  private wheelSettings: InstanceType<J['WheelSettingsWV']>[] = [];
  private tireModels: CombinedSlipTire[] = [];
  /** Wrijving van de ondergrond onder ieder wiel (uit GetCombinedFriction). */
  private surfaceFriction: number[] = [];
  /** Statische wiellast (N), voor de lastgevoeligheid. */
  private staticLoad: number[] = [];
  /** Snelheid van de auto (m/s), voor het vervagen van de gecombineerde slip bij stilstand. */
  private speedForTires = 0;
  readonly gearbox = new Gearbox();
  private engineThrottle = 0;
  /** Stand van de DRS-vleugel: 0 = dicht, 1 = helemaal open. */
  drs = 0;
  /** Eigen toerental-model zolang de koppeling open is (zie engineModel.ts); null = Jolt bepaalt. */
  private freeRPM: number | null = null;
  private wheelRight!: InstanceType<J['Vec3']>;
  private wheelUp!: InstanceType<J['Vec3']>;
  private tmpVec!: InstanceType<J['Vec3']>;
  /** Hoogte van het ophangpunt boven het wielhart-in-rust, per wiel. */
  private attachY: number[] = [];

  constructor(world: PhysicsWorld, layout: WheelLayout[], spawn: [number, number, number]) {
    this.J = world.Jolt;
    this.world = world;
    this.layout = layout;
    this.tuning = {
      mass: VEHICLE_MASS,
      frequencyFront: SUSPENSION.frequencyFront,
      frequencyRear: SUSPENSION.frequencyRear,
      damping: SUSPENSION.damping,
      antiRollFront: SUSPENSION.antiRollFront,
      antiRollRear: SUSPENSION.antiRollRear,
      maxTorque: ENGINE.maxTorque,
      tires: { ...TIRES },
      dragArea: AERO.dragArea,
      downforceArea: AERO.downforceArea,
    };
    this.build(spawn);
    world.onPreStep(this.applyAero);
  }

  // -------------------------------------------------------------------------------------------
  // Opbouw
  // -------------------------------------------------------------------------------------------
  private build(spawn: [number, number, number]) {
    const J = this.J;
    const v3 = (x: number, y: number, z: number) => new J.Vec3(x, y, z);

    // --- Collision shape: compound van boxen + verlaagd zwaartepunt -------------------------
    const compound = new J.StaticCompoundShapeSettings();
    const identity = new J.Quat(0, 0, 0, 1);
    for (const b of COLLISION_BOXES) {
      const half = v3((b.max[0] - b.min[0]) / 2, (b.max[1] - b.min[1]) / 2, (b.max[2] - b.min[2]) / 2);
      const center = v3((b.max[0] + b.min[0]) / 2, (b.max[1] + b.min[1]) / 2, (b.max[2] + b.min[2]) / 2);
      // compound houdt een Ref op de child-settings → niet zelf destroyen
      compound.AddShape(center, identity, new J.BoxShapeSettings(half, 0.04), 0);
      J.destroy(half);
      J.destroy(center);
    }
    compound.AddRef();
    const compoundResult = compound.Create();
    const compoundShape = compoundResult.Get();
    const com = compoundShape.GetCenterOfMass();
    const offset = v3(CENTER_OF_MASS[0] - com.GetX(), CENTER_OF_MASS[1] - com.GetY(), CENTER_OF_MASS[2] - com.GetZ());
    this.shape = new J.OffsetCenterOfMassShape(compoundShape, offset);
    this.shape.AddRef();
    J.destroy(offset);
    compound.Release(); // geeft settings + gecachte compound-ref vrij (offset-shape houdt eigen ref)

    // --- Body ----------------------------------------------------------------------------------
    const pos = new J.RVec3(spawn[0], spawn[1], spawn[2]);
    const bcs = new J.BodyCreationSettings(this.shape, pos, identity, J.EMotionType_Dynamic, LAYER_MOVING);
    bcs.mOverrideMassProperties = J.EOverrideMassProperties_CalculateInertia;
    bcs.mMassPropertiesOverride.mMass = this.tuning.mass;
    bcs.mAllowSleeping = false;
    bcs.mMotionQuality = J.EMotionQuality_LinearCast;
    bcs.mFriction = 0.5;
    bcs.mAngularDamping = 0.05;
    bcs.mLinearDamping = 0.0;
    this.body = this.world.bodies.CreateBody(bcs);
    this.bodyId = this.body.GetID();
    this.world.bodies.AddBody(this.bodyId, J.EActivation_Activate);
    J.destroy(bcs);
    J.destroy(pos);

    // --- Wielen --------------------------------------------------------------------------------
    const vcs = new J.VehicleConstraintSettings();
    vcs.AddRef();
    vcs.mMaxPitchRollAngle = Math.PI; // geen kunstmatige anti-kantel hulp
    vcs.mWheels.clear();

    this.attachY = this.layout.map((w) =>
      w.axle === 'front'
        ? SUSPENSION.maxLength - SUSPENSION.restCompressionFront
        : SUSPENSION.maxLength - SUSPENSION.restCompressionRear - SUSPENSION.rideRaiseRear,
    );
    for (const [wi, w] of this.layout.entries()) {
      const ws = new J.WheelSettingsWV();
      const p = v3(w.rest[0], w.rest[1] + this.attachY[wi], w.rest[2]);
      ws.mPosition = p;
      J.destroy(p);
      ws.mRadius = w.radius;
      ws.mWidth = w.width;
      ws.mSuspensionMinLength = w.axle === 'front' ? SUSPENSION.minLengthFront : SUSPENSION.minLengthRear;
      ws.mSuspensionMaxLength = SUSPENSION.maxLength;
      ws.mSuspensionPreloadLength = 0;
      ws.mSuspensionSpring.mMode = J.ESpringMode_FrequencyAndDamping;
      ws.mSuspensionSpring.mFrequency = w.axle === 'front' ? this.tuning.frequencyFront : this.tuning.frequencyRear;
      ws.mSuspensionSpring.mDamping = this.tuning.damping;
      ws.mInertia = TIRES.inertia;
      ws.mAngularDamping = TIRES.angularDamping;
      ws.mMaxSteerAngle = w.axle === 'front' ? STEERING.maxSteerAngle : 0;
      ws.mMaxBrakeTorque = w.axle === 'front' ? BRAKES.frontTorque : BRAKES.rearTorque;
      ws.mMaxHandBrakeTorque = w.axle === 'rear' ? BRAKES.handbrakeTorque : 0;
      fillLongitudinalCurve(ws.mLongitudinalFriction, this.tuning.tires, w.axle);
      fillLateralCurve(ws.mLateralFriction, this.tuning.tires, w.axle);
      vcs.mWheels.push_back(ws); // array houdt een Ref
    }

    // --- Anti-rollbars -------------------------------------------------------------------------
    vcs.mAntiRollBars.clear();
    for (const [l, r, k] of [
      [0, 1, this.tuning.antiRollFront],
      [2, 3, this.tuning.antiRollRear],
    ]) {
      const bar = new J.VehicleAntiRollBar();
      bar.mLeftWheel = l;
      bar.mRightWheel = r;
      bar.mStiffness = k;
      vcs.mAntiRollBars.push_back(bar); // by value
      J.destroy(bar);
    }

    // --- Aandrijflijn --------------------------------------------------------------------------
    const cs = new J.WheeledVehicleControllerSettings();
    const eng = cs.mEngine;
    eng.mMaxTorque = this.tuning.maxTorque;
    eng.mMinRPM = ENGINE.minRPM;
    eng.mMaxRPM = ENGINE.maxRPM;
    eng.mInertia = ENGINE.inertia;
    eng.mAngularDamping = ENGINE.angularDamping;
    eng.mNormalizedTorque.Clear();
    for (const [x, y] of ENGINE.torqueCurve) eng.mNormalizedTorque.AddPoint(x, y);

    const tr = cs.mTransmission;
    tr.mMode = J.ETransmissionMode_Manual; // schakelen + koppeling doet Gearbox (gearbox.ts)
    tr.mGearRatios.clear();
    for (const g of TRANSMISSION.gearRatios) tr.mGearRatios.push_back(g);
    tr.mReverseGearRatios.clear();
    for (const g of TRANSMISSION.reverseRatios) tr.mReverseGearRatios.push_back(g);
    tr.mSwitchTime = TRANSMISSION.switchTime;
    tr.mClutchReleaseTime = TRANSMISSION.clutchReleaseTime;
    tr.mSwitchLatency = TRANSMISSION.switchLatency;
    tr.mShiftUpRPM = TRANSMISSION.shiftUpRPM;
    tr.mShiftDownRPM = TRANSMISSION.shiftDownRPM;
    tr.mClutchStrength = TRANSMISSION.clutchStrength;

    cs.mDifferentials.clear();
    const addDiff = (left: number, right: number, torqueRatio: number) => {
      const d = new J.VehicleDifferentialSettings();
      d.mLeftWheel = left;
      d.mRightWheel = right;
      d.mDifferentialRatio = DIFFERENTIAL.finalDrive;
      d.mLimitedSlipRatio = DIFFERENTIAL.limitedSlipRatio;
      d.mEngineTorqueRatio = torqueRatio;
      cs.mDifferentials.push_back(d); // by value
      J.destroy(d);
    };
    if (DIFFERENTIAL.drive === 'rwd') addDiff(2, 3, 1);
    else if (DIFFERENTIAL.drive === 'fwd') addDiff(0, 1, 1);
    else {
      addDiff(0, 1, 0.4);
      addDiff(2, 3, 0.6);
    }
    cs.mDifferentialLimitedSlipRatio = DIFFERENTIAL.limitedSlipRatio;
    vcs.mController = cs; // Ref

    // --- Constraint ----------------------------------------------------------------------------
    this.constraint = new J.VehicleConstraint(this.body, vcs);
    this.constraint.AddRef(); // wij houden een eigen ref zodat RemoveConstraint hem niet vernietigt
    const tester = new J.VehicleCollisionTesterCastCylinder(LAYER_WHEELS, 0.05);
    this.constraint.SetVehicleCollisionTester(tester); // constraint houdt Ref
    this.world.system.AddConstraint(this.constraint);
    this.stepListener = new J.VehicleConstraintStepListener(this.constraint);
    this.world.system.AddStepListener(this.stepListener);
    this.controller = J.castObject(this.constraint.GetController(), J.WheeledVehicleController);

    // Jolt combineert standaard √(µband · µondergrond). Dan wordt een slick van 1.65 op asfalt (1.0)
    // effectief 1.28. Wij vermenigvuldigen: de bandcurves gelden dan op de referentie-ondergrond
    // (asfalt = 1.0) en een natte/gravel-ondergrond kan later simpelweg een lagere factor krijgen.
    this.callbacks = new J.VehicleConstraintCallbacksJS();
    this.surfaceFriction = this.layout.map(() => 1);
    this.callbacks.GetCombinedFriction = (wheel: number, _dir: number, tireFriction: number, body2Ptr: number) => {
      const f = J.wrapPointer(body2Ptr, J.Body).GetFriction();
      this.surfaceFriction[wheel] = f;
      return tireFriction * f;
    };
    this.callbacks.OnPreStepCallback = () => {};
    this.callbacks.OnPostCollideCallback = () => {};
    this.callbacks.OnPostStepCallback = () => {};
    this.callbacks.SetVehicleConstraint(this.constraint);
    vcs.Release();
    J.destroy(identity);

    // --- Bandenmodel: gecombineerde slip + lastgevoeligheid (zie tires.ts) ---------------------
    this.wheelSettings = this.layout.map((_, i) => J.castObject(this.constraint.GetWheel(i).GetSettings(), J.WheelSettingsWV));
    this.tireModels = this.layout.map((w) => new CombinedSlipTire(w.axle, this.tuning.tires));
    const g = 9.81 * this.tuning.mass;
    const wheelbase = this.layout[0].rest[2] - this.layout[2].rest[2];
    const frontShare = (CENTER_OF_MASS[2] - this.layout[2].rest[2]) / wheelbase;
    this.staticLoad = this.layout.map((w) => (g * (w.axle === 'front' ? frontShare : 1 - frontShare)) / 2);
    this.tireCallbacks = new J.WheeledVehicleControllerCallbacksJS();
    this.tireCallbacks.OnTireMaxImpulseCallback = (
      wheel: number,
      resultPtr: number,
      suspensionImpulse: number,
      _longFriction: number,
      _latFriction: number,
      longSlip: number,
      latSlip: number,
      dt: number,
    ) => {
      const [lo, hi] = TIRES.combinedSlipSpeed;
      const blend = Math.min(1, Math.max(0, (this.speedForTires - lo) / (hi - lo)));
      // Jolt geeft de slip angle in radialen (0..π); >90° = achteruit glijden → spiegelen.
      let deg = (Math.abs(latSlip) * 180) / Math.PI;
      if (deg > 90) deg = 180 - deg;
      const load = suspensionImpulse / Math.max(dt, 1e-6) / this.staticLoad[wheel];
      const [fx, fy] = this.tireModels[wheel].friction(Math.abs(longSlip), deg, load, blend);
      const surface = this.surfaceFriction[wheel];
      const r = J.wrapPointer(resultPtr, J.TireMaxImpulseCallbackResult);
      r.mLongitudinalImpulse = fx * surface * suspensionImpulse;
      r.mLateralImpulse = fy * surface * suspensionImpulse;
    };
    this.tireCallbacks.SetWheeledVehicleController(this.controller);

    // Wiel-model-space == body-space: rechts = -X (Jolt: forward × up), up = +Y.
    this.wheelRight = v3(-1, 0, 0);
    this.wheelUp = v3(0, 1, 0);
    this.tmpVec = v3(0, 0, 0);
  }

  // -------------------------------------------------------------------------------------------
  // Runtime
  // -------------------------------------------------------------------------------------------
  setDriverCommand(c: DriverCommand) {
    const tr = this.controller.GetTransmission();
    const out = this.gearbox.update(
      {
        throttle: c.throttle,
        engineRPM: this.controller.GetEngine().GetCurrentRPM(),
        wheelRPMAtClutch: this.controller.GetWheelSpeedAtClutch(),
        speed: this.forwardSpeed(),
        declutch: (BRAKES.handbrakeDeclutch && c.handBrake > 0.3) || !!c.declutch,
      },
      this.world.fixedDt,
    );
    tr.Set(out.gear, out.clutch);
    this.engineThrottle = out.throttle;

    // Koppeling open: de motor draait vrij → eigen model (traagheid, wrijving, stationair).
    // Jolt krijgt dan geen gas, anders zou het er zijn eigen (veel te snelle) optoeren bovenop zetten.
    let joltThrottle = out.throttle;
    const engine = this.controller.GetEngine();
    if (out.clutch <= 0.001) {
      const dt = this.world.fixedDt;
      const rpm = this.freeRPM ?? engine.GetCurrentRPM();
      if (out.blipRPM > 0) {
        // Auto-blip: snel naar het toerental van de lagere versnelling (~20 ms tijdconstante)
        this.freeRPM = rpm + (out.blipRPM - rpm) * (1 - Math.exp(-dt / 0.02));
        this.engineThrottle = 0.7; // hoorbare gasstoot voor het motorgeluid
      } else {
        this.freeRPM = freeRevStep(rpm, out.throttle, dt);
      }
      engine.SetCurrentRPM(this.freeRPM);
      joltThrottle = 0;
    } else {
      this.freeRPM = null;
    }
    // ABS: remkoppel per wiel schalen (Jolt kent alleen één reminvoer voor alle wielen). Zonder gas
    // komt daar de rolweerstand bij als klein vast remkoppel (houdt de auto stil op een flauwe
    // helling); de reminvoer naar Jolt is dan 1 en het pedaal zit in het koppel zelf. Met gas niet:
    // Jolt laat een remmend wiel de aandrijving niet goed opnemen, en de weerstand valt dan weg
    // tegen het motorkoppel.
    const brake = Math.max(0, Math.min(1, c.brake));
    const rolling = c.throttle < 0.01 ? BRAKES.rollingResistance : 0;
    for (let i = 0; i < this.wheelSettings.length; i++) {
      const base = this.layout[i].axle === 'front' ? BRAKES.frontTorque : BRAKES.rearTorque;
      const roll = rolling * this.staticLoad[i] * this.layout[i].radius;
      const scaled = base * (c.brakeScale?.[i] ?? 1);
      this.wheelSettings[i].mMaxBrakeTorque = rolling > 0 ? scaled * brake + roll : scaled;
    }
    this.speedForTires = Math.abs(this.forwardSpeed());
    this.controller.SetDriverInput(joltThrottle, c.right, rolling > 0 ? 1 : brake, c.handBrake);
  }

  private forwardSpeed() {
    const v = this.body.GetLinearVelocity();
    const vx = v.GetX(), vy = v.GetY(), vz = v.GetZ();
    const q = this.body.GetRotation();
    const x = q.GetX(), y = q.GetY(), z = q.GetZ(), w = q.GetW();
    return vx * 2 * (x * z + w * y) + vy * 2 * (y * z - w * x) + vz * (1 - 2 * (x * x + y * y));
  }

  /** Luchtweerstand + downforce; draait vóór iedere physics-step. */
  private applyAero = () => {
    const J = this.J;
    const v = this.body.GetLinearVelocity();
    const vx = v.GetX(), vy = v.GetY(), vz = v.GetZ();
    const speed = Math.hypot(vx, vy, vz);
    if (speed < 0.5) return;
    const q = 0.5 * AERO.airDensity * speed;
    // Luchtweerstand in het zwaartepunt
    const drag = -q * this.tuning.dragArea * (1 - DRS.dragReduction * this.drs);
    const fd = new J.Vec3(vx * drag, vy * drag, vz * drag);
    this.body.AddForce(fd);
    J.destroy(fd);

    // Downforce langs de lokale -Y as, verdeeld over voor- en achteras (aero-balans)
    const rot = this.body.GetRotation();
    this.tmpVec.Set(0, 1, 0);
    const up = rot.MulVec3(this.tmpVec);
    const ux = up.GetX(), uy = up.GetY(), uz = up.GetZ();
    const down = q * speed * this.tuning.downforceArea;
    const xf = this.body.GetWorldTransform();
    for (const [z, share] of [
      [this.layout[0].rest[2], AERO.frontBalance],
      [this.layout[2].rest[2], (1 - AERO.frontBalance) * (1 - DRS.rearDownforceReduction * this.drs)],
    ]) {
      this.tmpVec.Set(0, 0.3, z);
      const p = xf.MulVec3(this.tmpVec); // wereldpositie van het aangrijpingspunt
      const f = new J.Vec3(-ux * down * share, -uy * down * share, -uz * down * share);
      this.body.AddForce(f, p);
      J.destroy(f);
    }
  };

  readState(out?: VehicleState): VehicleState {
    const s: VehicleState =
      out ??
      ({
        pos: [0, 0, 0],
        quat: [0, 0, 0, 1],
        vel: [0, 0, 0],
        forwardSpeed: 0,
        rpm: 0,
        gear: 0,
        throttle: 0,
        angVel: [0, 0, 0],
        clutch: 0,
        engineTorque: 0,
        gearRatio: 0,
        wheels: this.layout.map(() => ({
          pos: [0, 0, 0],
          quat: [0, 0, 0, 1],
          contact: false,
          contactPoint: [0, 0, 0],
          attach: [0, 0, 0],
          suspensionLength: 0,
          longSlip: 0,
          surfaceSpeed: 0,
          latSlip: 0,
          surface: 1,
          load: 0,
          longForce: 0,
          latForce: 0,
          steerAngle: 0,
          angularVelocity: 0,
          bottomedOut: false,
        })),
      } as VehicleState);

    const p = this.body.GetPosition();
    s.pos[0] = p.GetX(); s.pos[1] = p.GetY(); s.pos[2] = p.GetZ();
    const q = this.body.GetRotation();
    s.quat[0] = q.GetX(); s.quat[1] = q.GetY(); s.quat[2] = q.GetZ(); s.quat[3] = q.GetW();
    const v = this.body.GetLinearVelocity();
    s.vel[0] = v.GetX(); s.vel[1] = v.GetY(); s.vel[2] = v.GetZ();
    // forward = rotatie * (0,0,1)
    const [x, y, z, w] = s.quat;
    const fx = 2 * (x * z + w * y), fy = 2 * (y * z - w * x), fz = 1 - 2 * (x * x + y * y);
    s.forwardSpeed = s.vel[0] * fx + s.vel[1] * fy + s.vel[2] * fz;

    const av = this.body.GetAngularVelocity();
    s.angVel[0] = av.GetX(); s.angVel[1] = av.GetY(); s.angVel[2] = av.GetZ();
    const engine = this.controller.GetEngine();
    const tr = this.controller.GetTransmission();
    s.rpm = engine.GetCurrentRPM();
    s.gear = tr.GetCurrentGear();
    s.throttle = this.engineThrottle;
    s.clutch = tr.GetClutchFriction();
    s.engineTorque = engine.GetTorque(this.engineThrottle);
    s.gearRatio = tr.GetCurrentRatio();
    const invDt = 1 / this.world.fixedDt;

    for (let i = 0; i < s.wheels.length; i++) {
      const ws = s.wheels[i];
      const m = this.constraint.GetWheelLocalTransform(i, this.wheelRight, this.wheelUp);
      const t = m.GetTranslation();
      ws.pos[0] = t.GetX(); ws.pos[1] = t.GetY(); ws.pos[2] = t.GetZ();
      const wq = m.GetQuaternion();
      ws.quat[0] = wq.GetX(); ws.quat[1] = wq.GetY(); ws.quat[2] = wq.GetZ(); ws.quat[3] = wq.GetW();
      const wheel = this.J.castObject(this.constraint.GetWheel(i), this.J.WheelWV);
      ws.contact = wheel.HasContact();
      if (ws.contact) {
        const c = wheel.GetContactPosition();
        ws.contactPoint[0] = c.GetX(); ws.contactPoint[1] = c.GetY(); ws.contactPoint[2] = c.GetZ();
      }
      ws.suspensionLength = wheel.GetSuspensionLength();
      ws.surfaceSpeed = wheel.GetAngularVelocity() * this.layout[i].radius;
      // Jolt geeft de slip zonder teken: draait het wiel trager dan de auto rijdt, dan blokkeert het.
      const slower = (ws.surfaceSpeed - s.forwardSpeed) * (s.forwardSpeed < 0 ? -1 : 1) < 0;
      ws.longSlip = slower ? -wheel.mLongitudinalSlip : wheel.mLongitudinalSlip;
      ws.latSlip = wheel.mLateralSlip;
      ws.surface = this.surfaceFriction[i] ?? 1;
      ws.load = ws.contact ? wheel.GetSuspensionLambda() * invDt : 0;
      ws.longForce = ws.contact ? wheel.GetLongitudinalLambda() * invDt : 0;
      ws.latForce = ws.contact ? wheel.GetLateralLambda() * invDt : 0;
      ws.steerAngle = wheel.GetSteerAngle();
      ws.angularVelocity = wheel.GetAngularVelocity();
      ws.bottomedOut = wheel.HasHitHardPoint();
      const r = this.layout[i].rest;
      ws.attach[0] = r[0]; ws.attach[1] = r[1] + this.attachY[i]; ws.attach[2] = r[2];
    }
    return s;
  }

  /** Zet de auto rechtop terug op een positie, alle snelheden op nul. */
  reset(pos: [number, number, number], yaw = 0) {
    const J = this.J;
    const p = new J.RVec3(pos[0], pos[1], pos[2]);
    const q = new J.Quat(0, Math.sin(yaw / 2), 0, Math.cos(yaw / 2));
    const zero = new J.Vec3(0, 0, 0);
    this.world.bodies.SetPositionAndRotation(this.bodyId, p, q, J.EActivation_Activate);
    this.body.SetLinearVelocity(zero);
    this.body.SetAngularVelocity(zero);
    for (let i = 0; i < this.layout.length; i++) this.constraint.GetWheel(i).SetAngularVelocity(0);
    this.controller.GetEngine().SetCurrentRPM(ENGINE.idleRPM);
    this.freeRPM = null;
    this.gearbox.reset();
    this.drs = 0;
    this.controller.GetTransmission().Set(0, 0);
    J.destroy(p);
    J.destroy(q);
    J.destroy(zero);
  }

  get maxRPM() {
    return ENGINE.maxRPM;
  }

  dispose() {
    const J = this.J;
    const sys = this.world.system;
    sys.RemoveStepListener(this.stepListener);
    J.destroy(this.stepListener);
    sys.RemoveConstraint(this.constraint);
    this.constraint.Release(); // laatste ref → constraint + controller + tester worden opgeruimd
    J.destroy(this.callbacks);
    J.destroy(this.tireCallbacks);
    this.world.bodies.RemoveBody(this.bodyId);
    this.world.bodies.DestroyBody(this.bodyId);
    this.shape.Release();
    J.destroy(this.wheelRight);
    J.destroy(this.wheelUp);
    J.destroy(this.tmpVec);
  }
}
