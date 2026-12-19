import { VEHICLE_MASS } from '../config';
import { LAYER_REMOTE, type JoltModule, type PhysicsWorld } from './world';

type J = JoltModule;

/** Hoe hard een weggeduwde auto terugveert naar zijn online stand (1/s). Laag = zacht, zoals echte massa. */
const POS_GAIN = 6;
const ROT_GAIN = 8;
/** Verder dan dit van zijn online stand (reset, teleport): meteen neerzetten. */
const SNAP_DISTANCE = 4;

interface Remote {
  id: InstanceType<J['BodyID']>;
  /** Online stand aan het eind van de steps van dit frame. */
  pos: Float64Array;
  quat: Float64Array;
  /** Snelheid volgens de online standen (m/s, rad/s). */
  vel: Float64Array;
  ang: Float64Array;
}

/**
 * De auto's van andere spelers als botsbare bodies met de massa en vorm van een echte auto. Elke step
 * krijgen ze de snelheid uit hun online standen plus een zachte veer naar die stand. Bij een botsing
 * delen beide auto's de klap zoals twee even zware auto's: de eigen auto krijgt zijn deel, de ander
 * wijkt even uit en veert terug (bij hem zelf rekent zijn eigen game zijn deel uit).
 */
export class RemoteBodies {
  private readonly J: J;
  private readonly cars = new Map<number, Remote>();
  private readonly rp: InstanceType<J['RVec3']>;
  private readonly rq: InstanceType<J['Quat']>;
  private readonly v: InstanceType<J['Vec3']>;

  constructor(
    private readonly world: PhysicsWorld,
    private readonly shape: InstanceType<J['Shape']>,
  ) {
    this.J = world.Jolt;
    this.rp = new this.J.RVec3(0, 0, 0);
    this.rq = new this.J.Quat(0, 0, 0, 1);
    this.v = new this.J.Vec3(0, 0, 0);
    world.onPreStep(this.preStep);
  }

  /**
   * Online stand van auto `id` aan het eind van de komende `dt` seconden simulatie. Een nieuwe auto
   * wordt er meteen neergezet.
   */
  moveTo(id: number, pos: ArrayLike<number>, quat: ArrayLike<number>, dt: number) {
    const r = this.cars.get(id);
    if (!r) {
      this.create(id, pos, quat);
      return;
    }
    if (dt <= 0) return;
    for (let k = 0; k < 3; k++) {
      r.vel[k] = (pos[k] - r.pos[k]) / dt;
      r.pos[k] = pos[k];
    }
    // hoeksnelheid uit dq = nieuw · conj(oud)
    const [ax, ay, az, aw] = r.quat;
    let [bx, by, bz, bw] = [quat[0], quat[1], quat[2], quat[3]];
    if (ax * bx + ay * by + az * bz + aw * bw < 0) [bx, by, bz, bw] = [-bx, -by, -bz, -bw];
    const dx = bw * -ax + bx * aw + by * -az - bz * -ay;
    const dy = bw * -ay - bx * -az + by * aw + bz * -ax;
    const dz = bw * -az + bx * -ay - by * -ax + bz * aw;
    const dw = bw * aw - bx * -ax - by * -ay - bz * -az;
    const s = dw < 0 ? -2 : 2;
    r.ang[0] = (s * dx) / dt;
    r.ang[1] = (s * dy) / dt;
    r.ang[2] = (s * dz) / dt;
    r.quat[0] = bx; r.quat[1] = by; r.quat[2] = bz; r.quat[3] = bw;
  }

  /** Auto weghalen (speler weg of al even niets van gehoord). */
  remove(id: number) {
    const r = this.cars.get(id);
    if (!r) return;
    this.world.bodies.RemoveBody(r.id);
    this.world.bodies.DestroyBody(r.id);
    this.cars.delete(id);
  }

  has(id: number) {
    return this.cars.has(id);
  }

  dispose() {
    for (const id of [...this.cars.keys()]) this.remove(id);
    this.J.destroy(this.rp);
    this.J.destroy(this.rq);
    this.J.destroy(this.v);
  }

  private create(id: number, pos: ArrayLike<number>, quat: ArrayLike<number>) {
    const { J, rp, rq } = this;
    rp.Set(pos[0], pos[1], pos[2]);
    rq.Set(quat[0], quat[1], quat[2], quat[3]);
    const cs = new J.BodyCreationSettings(this.shape, rp, rq, J.EMotionType_Dynamic, LAYER_REMOTE);
    cs.mOverrideMassProperties = J.EOverrideMassProperties_CalculateInertia;
    cs.mMassPropertiesOverride.mMass = VEHICLE_MASS;
    cs.mGravityFactor = 0;
    cs.mAllowSleeping = false;
    cs.mMotionQuality = J.EMotionQuality_LinearCast;
    cs.mFriction = 0.2;
    cs.mRestitution = 0;
    cs.mLinearDamping = 0;
    cs.mAngularDamping = 0;
    const body = this.world.bodies.CreateAndAddBody(cs, J.EActivation_Activate);
    J.destroy(cs);
    this.cars.set(id, {
      id: body,
      pos: Float64Array.from([pos[0], pos[1], pos[2]]),
      quat: Float64Array.from([quat[0], quat[1], quat[2], quat[3]]),
      vel: new Float64Array(3),
      ang: new Float64Array(3),
    });
  }

  /** Vóór elke physics-step: snelheid = die van de online stand + een zachte veer ernaartoe. */
  private readonly preStep = () => {
    const { J, v, rp, rq } = this;
    const bodies = this.world.bodies;
    for (const r of this.cars.values()) {
      const p = bodies.GetPosition(r.id);
      const ex = r.pos[0] - p.GetX(), ey = r.pos[1] - p.GetY(), ez = r.pos[2] - p.GetZ();
      if (ex * ex + ey * ey + ez * ez > SNAP_DISTANCE * SNAP_DISTANCE) {
        rp.Set(r.pos[0], r.pos[1], r.pos[2]);
        rq.Set(r.quat[0], r.quat[1], r.quat[2], r.quat[3]);
        bodies.SetPositionAndRotation(r.id, rp, rq, J.EActivation_Activate);
      }
      v.Set(r.vel[0] + ex * POS_GAIN, r.vel[1] + ey * POS_GAIN, r.vel[2] + ez * POS_GAIN);
      bodies.SetLinearVelocity(r.id, v);
      // rotatiefout: 2 · xyz van (doel · conj(nu))
      const q = bodies.GetRotation(r.id);
      const ax = q.GetX(), ay = q.GetY(), az = q.GetZ(), aw = q.GetW();
      const [bx, by, bz, bw] = r.quat;
      const dx = bw * -ax + bx * aw + by * -az - bz * -ay;
      const dy = bw * -ay - bx * -az + by * aw + bz * -ax;
      const dz = bw * -az + bx * -ay - by * -ax + bz * aw;
      const dw = bw * aw - bx * -ax - by * -ay - bz * -az;
      const s = dw < 0 ? -2 : 2;
      v.Set(r.ang[0] + s * dx * ROT_GAIN, r.ang[1] + s * dy * ROT_GAIN, r.ang[2] + s * dz * ROT_GAIN);
      bodies.SetAngularVelocity(r.id, v);
    }
  };
}
