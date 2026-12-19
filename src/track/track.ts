import { Box3, Group, Mesh, MeshStandardMaterial, PlaneGeometry, Vector3, type Material, type Texture } from 'three/webgpu';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import type { CircuitDef } from '../config';

/** Hoogte van het wegdek boven de grondplaat (tegen z-fighting). */
const ROAD_LIFT = 0.02;
/** Anisotrope filtering voor de circuittexturen (wegdek onder een schuine hoek blijft scherp). */
const ANISOTROPY = 8;

export interface Circuit {
  def: CircuitDef;
  root: Group;
  /** Startpositie op het wegdek, met de neus langs de baan. */
  spawn: { position: [number, number, number]; yaw: number };
  /**
   * Startvakken (uit Blender: `overtake_grid` op het wegdek), vak 0 = pole. Leeg als het circuit er
   * geen heeft; dan staat iedereen op spawn.
   */
  grid: { position: [number, number, number]; yaw: number }[];
  /** Start/finish voor de rondetimer, plus de middenlijn in rijrichting (begint bij de lijn). */
  timing: TrackTiming | null;
  /**
   * Botsvorm voor een 3D-circuit (hoogteverschil): alle driehoeken in wereld-space. null = vlak
   * circuit, de auto rijdt dan op de vlakke vloer.
   */
  collision: CollisionPart[] | null;
  dispose(): void;
}

export interface TrackTiming {
  /** Midden van de start/finish-lijn (wereld). */
  center: Vector3;
  /** Rijrichting over de lijn (horizontaal, genormaliseerd). */
  forward: Vector3;
  /** Baanbreedte bij de lijn (m). */
  width: number;
  /** Middenlijn van de baan in rijrichting, vanaf de start/finish (één punt per randpaar). */
  path: Vector3[];
  /** Baanbreedte (m) per punt van path. */
  widths: number[];
}

/**
 * Laadt een circuit. Twee soorten GLB:
 *  - vlak (Array + Curve uit Blender, zonder texturen): de mesh krijgt één effen kleur en de
 *    physics rijdt op de vlakke vloer;
 *  - 3D (met hoogte, texturen en `overtake_path` in de extras van het wegdek): de materialen uit
 *    de GLB blijven, alle meshes worden de botsvorm en de start/finish komt uit de middenlijn.
 * In beide gevallen wordt het circuit rond (0, 0) gelegd met de onderkant net boven de grondplaat.
 */
export async function loadCircuit(def: CircuitDef, roadColor: number): Promise<Circuit> {
  const gltf = await new GLTFLoader().loadAsync(def.url);
  const material = new MeshStandardMaterial({ color: roadColor, roughness: 0.85, metalness: 0, name: 'Wegdek' });
  const root = new Group();
  root.name = `circuit:${def.id}`;
  root.add(gltf.scene);

  let pathNode = null as Mesh | null;
  gltf.scene.traverse((o) => {
    if (!pathNode && Array.isArray(o.userData.overtake_path)) pathNode = o as Mesh;
  });
  const is3d = pathNode !== null;

  gltf.scene.traverse((o) => {
    const m = o as Mesh;
    if (!m.isMesh) return;
    m.receiveShadow = true;
    if (is3d) {
      for (const mat of ([] as Material[]).concat(m.material)) {
        const sm = mat as MeshStandardMaterial;
        for (const t of [sm.map, sm.normalMap, sm.roughnessMap, sm.metalnessMap] as (Texture | null)[]) {
          if (t) t.anisotropy = ANISOTROPY;
        }
      }
      return;
    }
    for (const mat of ([] as Material[]).concat(m.material)) mat.dispose();
    m.material = material;
  });

  // Centreren in XZ, onderkant op ROAD_LIFT.
  root.updateMatrixWorld(true);
  const box = new Box3().setFromObject(root);
  const center = box.getCenter(new Vector3());
  root.position.set(-center.x, ROAD_LIFT - box.min.y, -center.z);
  root.updateMatrixWorld(true);

  const size = box.getSize(new Vector3());
  console.info(`[overtake] ${def.name}: ${size.x.toFixed(0)} × ${size.z.toFixed(0)} m`);

  const line = pathNode ? lineFromPath(pathNode) : startLine(root);
  const scene = new Group();
  scene.add(root);
  if (line) scene.add(startLineMesh(line));

  return {
    def,
    root: scene,
    spawn: findSpawn(line),
    grid: pathNode ? gridFromPath(pathNode) : [],
    timing: line,
    collision: is3d ? collisionMesh(root) : null,
    dispose() {
      const disposed = new Set<Material>();
      scene.traverse((o) => {
        const m = o as Mesh;
        if (!m.isMesh) return;
        m.geometry.dispose();
        for (const mat of ([] as Material[]).concat(m.material)) {
          if (mat === material || disposed.has(mat)) continue;
          disposed.add(mat);
          const sm = mat as MeshStandardMaterial;
          for (const t of [sm.map, sm.normalMap, sm.roughnessMap, sm.metalnessMap]) t?.dispose();
          mat.dispose();
        }
      });
      material.dispose();
    },
  };
}

/**
 * Start/finish uit de middenlijn die Blender in de extras van het wegdek zet (`overtake_path`:
 * x, y, z per punt in glTF-assen, in rijrichting, het eerste punt op de lijn; `overtake_width`:
 * baanbreedte per punt).
 */
function lineFromPath(node: Mesh): TrackTiming | null {
  const flat = node.userData.overtake_path as number[];
  const widths = node.userData.overtake_width as number[] | undefined;
  if (flat.length < 30) return null;
  const path: Vector3[] = [];
  for (let i = 0; i + 2 < flat.length; i += 3) {
    path.push(new Vector3(flat[i], flat[i + 1], flat[i + 2]).applyMatrix4(node.matrixWorld));
  }
  const center = path[0].clone();
  // richting: ~10 m vooruit (punten liggen ongeveer 2 m uit elkaar)
  const ahead = path[Math.min(5, path.length - 1)];
  const forward = ahead.clone().sub(center).setY(0).normalize();
  return { center, forward, width: widths?.[0] ?? 15, path, widths: path.map((_, i) => widths?.[i] ?? widths?.[0] ?? 15) };
}

/**
 * Startvakken: per vak 6 getallen in hetzelfde assenstelsel als `overtake_path`: de plek van de auto
 * (onderkant wielen op het wegdek) en een punt 1 m vooruit (voor de richting).
 */
function gridFromPath(node: Mesh): Circuit['grid'] {
  const flat = node.userData.overtake_grid as number[] | undefined;
  if (!Array.isArray(flat)) return [];
  const grid: Circuit['grid'] = [];
  for (let i = 0; i + 5 < flat.length; i += 6) {
    const p = new Vector3(flat[i], flat[i + 1], flat[i + 2]).applyMatrix4(node.matrixWorld);
    const a = new Vector3(flat[i + 3], flat[i + 4], flat[i + 5]).applyMatrix4(node.matrixWorld).sub(p);
    grid.push({ position: [p.x, p.y + SPAWN_LIFT, p.z], yaw: Math.atan2(a.x, a.z) });
  }
  return grid;
}

/** Berijdbare ondergrond: samen in één gelaste Jolt-mesh (naden zonder spookbotsingen). */
const DRIVABLE = /^(Wegdek|Pitstraat|Pit_Uitloop|Pit_Tunnel|Randlijn|Uitloop|Runoff|Curbs|Zijwegen|Terrein|Ondergrond)/;
/** Max. driehoeken per Jolt-mesh voor de rest (muren, hekken, decor). */
const CHUNK_TRIS = 120_000;

export interface CollisionPart {
  vertices: Float32Array;
  indices: Uint32Array;
}

/** Vertices lassen + driehoeken verzamelen voor één Jolt-mesh. */
class CollisionBuilder {
  verts: number[] = [];
  idx: number[] = [];
  private weld = new Map<string, number>();
  private v = new Vector3();

  add(m: Mesh) {
    const { verts, idx, weld, v } = this;
    const q = (x: number) => Math.round(x * 200); // 5 mm
    const pos = m.geometry.attributes.position;
    const remap = new Uint32Array(pos.count);
    for (let i = 0; i < pos.count; i++) {
      v.fromBufferAttribute(pos, i).applyMatrix4(m.matrixWorld);
      const key = `${q(v.x)},${q(v.y)},${q(v.z)}`;
      let n = weld.get(key);
      if (n === undefined) {
        n = verts.length / 3;
        verts.push(v.x, v.y, v.z);
        weld.set(key, n);
      }
      remap[i] = n;
    }
    const index = m.geometry.index;
    // De wielen (cylinder-cast) zien alleen voorkanten. Daarom: een driehoek die naar beneden
    // wijst wordt omgedraaid (rijbaar, ook als de normalen in Blender verkeerd staan) en een steile
    // driehoek (muur, bord) krijgt ook een achterkant, zodat de auto er van beide kanten op botst.
    const push = (a: number, b: number, c: number) => {
      if (a === b || b === c || a === c) return; // geen gedegenereerde driehoeken
      const ax = verts[a * 3], ay = verts[a * 3 + 1], az = verts[a * 3 + 2];
      const ux = verts[b * 3] - ax, uy = verts[b * 3 + 1] - ay, uz = verts[b * 3 + 2] - az;
      const vx = verts[c * 3] - ax, vy = verts[c * 3 + 1] - ay, vz = verts[c * 3 + 2] - az;
      const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      const len = Math.hypot(nx, ny, nz);
      if (len < 1e-9) return;
      const up = ny / len;
      if (up < -0.3) idx.push(a, c, b);
      else if (up <= 0.3) idx.push(a, b, c, a, c, b);
      else idx.push(a, b, c);
    };
    if (index)
      for (let i = 0; i < index.count; i += 3)
        push(remap[index.getX(i)], remap[index.getX(i + 1)], remap[index.getX(i + 2)]);
    else for (let i = 0; i < pos.count; i += 3) push(remap[i], remap[i + 1], remap[i + 2]);
  }

  get tris() {
    return this.idx.length / 3;
  }

  done(): CollisionPart {
    return { vertices: new Float32Array(this.verts), indices: new Uint32Array(this.idx) };
  }
}

/**
 * Alle driehoeken van het circuit in wereld-space, als een paar statische Jolt-meshes.
 * De berijdbare ondergrond is één mesh waarin vertices op dezelfde plek (naad wegdek/uitloop/
 * pitstraat, UV-naden) worden samengevoegd: Jolt herkent alleen gedeelde randen als "inactief".
 * Een losse naad zou een actieve rand zijn waar een wiel tegenaan kan stoten (spookbotsing).
 * De rest (muren, hekken, decor) gaat in blokken van max. CHUNK_TRIS: Jolt (wasm) heeft een vast
 * geheugen, en één mesh van het hele circuit past daar bij het bouwen niet in (OOM).
 */
function collisionMesh(root: Group): CollisionPart[] {
  const drive = new CollisionBuilder();
  const rest: CollisionBuilder[] = [new CollisionBuilder()];
  root.traverse((o) => {
    const m = o as Mesh;
    if (!m.isMesh) return;
    // naam van de node uit Blender (meerdere materialen = groep met kind-meshes)
    const p = m.parent;
    const name = p && !(p as Mesh).isMesh && p.name && m.name.startsWith(p.name) ? p.name : m.name;
    // lampkoppen hoog in de lichtmasten: geen botsvorm nodig
    if (m.name.toUpperCase().includes('EMISSION')) return;
    // geschilderde lijnen (startvakken) liggen 1 cm boven het asfalt: geen randje om over te stuiteren
    if (name.startsWith('Startvakken')) return;
    if (DRIVABLE.test(name)) return drive.add(m);
    if (rest[rest.length - 1].tris > CHUNK_TRIS) rest.push(new CollisionBuilder());
    rest[rest.length - 1].add(m);
  });
  return [drive, ...rest].filter((b) => b.tris > 0).map((b) => b.done());
}

/** Hoe ver de auto achter de start/finish staat (m): poleposition. */
const POLE_BEHIND_LINE = 10;
/** Hoogte boven het wegdek waarop de auto start / reset (m). Was 0,3: dan viel hij zichtbaar. */
const SPAWN_LIFT = 0.03;

/**
 * De circuits komen uit Blender als Array + Curve: de vertices lopen in rijrichting langs de baan,
 * steeds een paar (linker- en rechterrand). Het begin van de curve is de start/finish-lijn (bij
 * beide circuits halverwege het rechte stuk langs de pits); de rijrichting is de volgorde van de
 * mesh (tegen de klok in, zoals de echte races).
 */
function startLine(root: Group) {
  let mesh: Mesh | null = null;
  root.traverse((o) => {
    if (!mesh && (o as Mesh).isMesh) mesh = o as Mesh;
  });
  if (!mesh) return null;
  const m = mesh as Mesh;
  const p = m.geometry.attributes.position;
  const at = (i: number) => new Vector3().fromBufferAttribute(p, i).applyMatrix4(m.matrixWorld);
  const mean = (from: number, to: number) => {
    const c = new Vector3();
    for (let i = from; i < to; i++) c.add(at(i));
    return c.divideScalar(to - from);
  };
  const left = at(0), right = at(1);
  const center = left.clone().add(right).multiplyScalar(0.5);
  // richting: van het begin naar ~10 m verder (gemiddelde van beide randen)
  const ahead = mean(Math.min(20, p.count - 10), Math.min(30, p.count));
  const forward = ahead.sub(mean(0, 4)).setY(0).normalize();
  // Middenlijn: opeenvolgende randparen. Op de naden van de Array staan dubbele vertices, waardoor
  // de paren verspringen; daarom alleen paren tellen die echt dwars over de baan liggen.
  const width = left.distanceTo(right);
  const path: Vector3[] = [];
  for (let i = 0; i + 1 < p.count; ) {
    const a = at(i), b = at(i + 1);
    if (Math.abs(a.distanceTo(b) - width) > 0.5) {
      i++;
      continue;
    }
    const mid = a.add(b).multiplyScalar(0.5);
    if (!path.length || mid.distanceTo(path[path.length - 1]) > 0.5) path.push(mid);
    i += 2;
  }
  return { center, forward, width, path, widths: path.map(() => width) };
}

function findSpawn(line: ReturnType<typeof startLine>): Circuit['spawn'] {
  if (!line) return { position: [0, 0.5, 0], yaw: 0 };
  const pos = line.center.clone().addScaledVector(line.forward, -POLE_BEHIND_LINE);
  // Oorsprong van de auto = onderkant wielen; 3 cm erboven valt hij vrijwel direct op zijn wielen.
  return { position: [pos.x, pos.y + SPAWN_LIFT, pos.z], yaw: Math.atan2(line.forward.x, line.forward.z) };
}

/** Witte start/finish-streep dwars over de baan. */
function startLineMesh(line: NonNullable<ReturnType<typeof startLine>>) {
  const geo = new PlaneGeometry(line.width, 1.2);
  geo.rotateX(-Math.PI / 2);
  const mat = new MeshStandardMaterial({ color: 0xf2f2f2, roughness: 0.7, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
  const mesh = new Mesh(geo, mat);
  mesh.name = 'startFinish';
  mesh.receiveShadow = true;
  mesh.position.copy(line.center).setY(line.center.y + 0.005);
  mesh.rotation.y = Math.atan2(line.forward.x, line.forward.z);
  return mesh;
}
