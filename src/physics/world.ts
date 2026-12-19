import initJolt from 'jolt-physics/wasm-compat';
import { PHYSICS_HZ } from '../config';

export type JoltModule = Awaited<ReturnType<typeof initJolt>>;

const LAYER_NON_MOVING = 0;
export const LAYER_MOVING = 1;
/** Auto's van andere spelers (kinematisch): botsen alleen met de eigen auto. */
export const LAYER_REMOTE = 2;
/** Alleen voor de wielen-cast van de eigen auto: ziet alleen het circuit (niet over andere auto's rijden). */
export const LAYER_WHEELS = 3;
const NUM_OBJECT_LAYERS = 4;

/**
 * Dunne wrapper rond de Jolt PhysicsSystem. Bewust zonder Three.js-afhankelijkheden zodat dit
 * (samen met vehicle.ts) later in een Web Worker kan draaien.
 */
export class PhysicsWorld {
  readonly Jolt: JoltModule;
  readonly jolt: InstanceType<JoltModule['JoltInterface']>;
  readonly system: InstanceType<JoltModule['PhysicsSystem']>;
  readonly bodies: InstanceType<JoltModule['BodyInterface']>;
  readonly fixedDt = 1 / PHYSICS_HZ;

  private groundId: InstanceType<JoltModule['BodyID']> | null = null;
  private staticIds: InstanceType<JoltModule['BodyID']>[] = [];
  private preStepHooks: ((dt: number) => void)[] = [];

  private constructor(Jolt: JoltModule) {
    this.Jolt = Jolt;
    const settings = new Jolt.JoltSettings();
    settings.mMaxWorkerThreads = 1;

    const objectFilter = new Jolt.ObjectLayerPairFilterTable(NUM_OBJECT_LAYERS);
    objectFilter.EnableCollision(LAYER_NON_MOVING, LAYER_MOVING);
    objectFilter.EnableCollision(LAYER_MOVING, LAYER_MOVING);
    objectFilter.EnableCollision(LAYER_MOVING, LAYER_REMOTE);
    objectFilter.EnableCollision(LAYER_WHEELS, LAYER_NON_MOVING);

    const BP_NON_MOVING = new Jolt.BroadPhaseLayer(0);
    const BP_MOVING = new Jolt.BroadPhaseLayer(1);
    const bpInterface = new Jolt.BroadPhaseLayerInterfaceTable(NUM_OBJECT_LAYERS, 2);
    bpInterface.MapObjectToBroadPhaseLayer(LAYER_NON_MOVING, BP_NON_MOVING);
    bpInterface.MapObjectToBroadPhaseLayer(LAYER_MOVING, BP_MOVING);
    bpInterface.MapObjectToBroadPhaseLayer(LAYER_REMOTE, BP_MOVING);
    bpInterface.MapObjectToBroadPhaseLayer(LAYER_WHEELS, BP_MOVING);
    Jolt.destroy(BP_NON_MOVING);
    Jolt.destroy(BP_MOVING);

    settings.mObjectLayerPairFilter = objectFilter;
    settings.mBroadPhaseLayerInterface = bpInterface;
    settings.mObjectVsBroadPhaseLayerFilter = new Jolt.ObjectVsBroadPhaseLayerFilterTable(
      bpInterface,
      2,
      objectFilter,
      NUM_OBJECT_LAYERS,
    );

    // JoltInterface neemt eigendom over van de filters/interfaces in settings.
    this.jolt = new Jolt.JoltInterface(settings);
    Jolt.destroy(settings);
    this.system = this.jolt.GetPhysicsSystem();
    this.bodies = this.system.GetBodyInterface();

    const g = new Jolt.Vec3(0, -9.81, 0);
    this.system.SetGravity(g);
    Jolt.destroy(g);
  }

  static async create(): Promise<PhysicsWorld> {
    const Jolt = await initJolt();
    return new PhysicsWorld(Jolt);
  }

  /** Statische vangvloer: een grote, dunne box met de bovenkant op `topY`. */
  addGround(halfSize: number, friction = 1.0, topY = 0) {
    const J = this.Jolt;
    const half = new J.Vec3(halfSize, 0.5, halfSize);
    const shape = new J.BoxShape(half, 0.05);
    const pos = new J.RVec3(0, topY - 0.5, 0);
    const rot = new J.Quat(0, 0, 0, 1);
    const cs = new J.BodyCreationSettings(shape, pos, rot, J.EMotionType_Static, LAYER_NON_MOVING);
    cs.mFriction = friction;
    this.groundId = this.bodies.CreateAndAddBody(cs, J.EActivation_DontActivate);
    J.destroy(cs); // laat de ref op de shape los; de body houdt zijn eigen ref
    J.destroy(half);
    J.destroy(pos);
    J.destroy(rot);
  }

  /**
   * Statische driehoeksmesh (bv. muren, hellingen, een circuit).
   * `vertices` = xyz in wereld-space, `indices` = drie per driehoek.
   */
  addStaticMesh(vertices: Float32Array, indices: Uint32Array, friction = 0.5) {
    const J = this.Jolt;
    const verts = new J.VertexList();
    verts.reserve(vertices.length / 3);
    const f = new J.Float3(0, 0, 0);
    for (let i = 0; i < vertices.length; i += 3) {
      f.x = vertices[i];
      f.y = vertices[i + 1];
      f.z = vertices[i + 2];
      verts.push_back(f);
    }
    J.destroy(f);
    const tris = new J.IndexedTriangleList();
    tris.reserve(indices.length / 3);
    const t = new J.IndexedTriangle(0, 0, 0, 0);
    for (let i = 0; i < indices.length; i += 3) {
      t.set_mIdx(0, indices[i]);
      t.set_mIdx(1, indices[i + 1]);
      t.set_mIdx(2, indices[i + 2]);
      tris.push_back(t);
    }
    J.destroy(t);
    const materials = new J.PhysicsMaterialList();
    const settings = new J.MeshShapeSettings(verts, tris, materials);
    const result = settings.Create();
    J.destroy(verts);
    J.destroy(tris);
    J.destroy(materials);
    if (result.HasError()) {
      const err = result.GetError().c_str();
      J.destroy(settings);
      throw new Error(`MeshShape: ${err}`);
    }
    const shape = result.Get();
    const pos = new J.RVec3(0, 0, 0);
    const rot = new J.Quat(0, 0, 0, 1);
    const cs = new J.BodyCreationSettings(shape, pos, rot, J.EMotionType_Static, LAYER_NON_MOVING);
    cs.mFriction = friction;
    this.staticIds.push(this.bodies.CreateAndAddBody(cs, J.EActivation_DontActivate));
    J.destroy(cs);
    J.destroy(settings);
    J.destroy(pos);
    J.destroy(rot);
  }

  private roofRay: ((x: number, y: number, z: number) => boolean) | null = null;
  /** Zit er recht boven dit punt (2 tot 14 m hoger) iets van het circuit, zoals een tunneldak? */
  isCovered(x: number, y: number, z: number): boolean {
    if (!this.roofRay) {
      const J = this.Jolt;
      const ray = new J.RRayCast(new J.RVec3(0, 0, 0), new J.Vec3(0, -12, 0));
      const settings = new J.RayCastSettings();
      const hit = new J.CastRayAnyHitCollisionCollector();
      const bp = new J.DefaultBroadPhaseLayerFilter(this.jolt.GetObjectVsBroadPhaseLayerFilter(), LAYER_WHEELS);
      const obj = new J.DefaultObjectLayerFilter(this.jolt.GetObjectLayerPairFilter(), LAYER_WHEELS);
      const body = new J.BodyFilter();
      const shape = new J.ShapeFilter();
      const from = new J.RVec3(0, 0, 0);
      this.roofRay = (px, py, pz) => {
        from.Set(px, py + 14, pz);
        ray.mOrigin = from;
        hit.Reset();
        this.system.GetNarrowPhaseQuery().CastRay(ray, settings, hit, bp, obj, body, shape);
        return hit.HadHit();
      };
    }
    return this.roofRay(x, y, z);
  }

  /** Callbacks die vlak voor iedere Jolt-step draaien (bv. aerodynamische krachten). */
  onPreStep(fn: (dt: number) => void) {
    this.preStepHooks.push(fn);
  }

  step() {
    for (const fn of this.preStepHooks) fn(this.fixedDt);
    this.jolt.Step(this.fixedDt, 1);
  }

  dispose() {
    const J = this.Jolt;
    if (this.groundId) {
      this.bodies.RemoveBody(this.groundId);
      this.bodies.DestroyBody(this.groundId);
      this.groundId = null;
    }
    for (const id of this.staticIds) {
      this.bodies.RemoveBody(id);
      this.bodies.DestroyBody(id);
    }
    this.staticIds = [];
    J.destroy(this.jolt);
  }
}
