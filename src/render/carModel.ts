import { Box3, BufferAttribute, BufferGeometry, DoubleSide, Group, Matrix4, Mesh, MeshBasicMaterial, Quaternion, Vector3, type Material, type MeshPhysicalMaterial, type Object3D, type Texture } from 'three/webgpu';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { mergeGeometries, mergeVertices, toCreasedNormals } from 'three/addons/utils/BufferGeometryUtils.js';
import { computeWheelLayout, type WheelLayout } from '../vehicle/layout';
import { applyLampMaterials } from './materials';

export interface WheelDimensions {
  radius: number;
  width: number;
  /** Midden van de band in wiel-model-space (origin van Wheel.glb ligt op de naaf, niet in het midden). */
  center: Vector3;
}

export interface CarVisual {
  /** Root die de wereldtransform van de Jolt-body volgt (origin = model-origin = body-origin). */
  root: Group;
  /** Eén pivot per wiel, kind van root; krijgt de lokale Jolt-wheel transform. */
  wheelPivots: Group[];
  /** Per wiel: houder van de remklauw. Veert en stuurt mee met het wiel, maar draait niet rond. */
  uprights: Group[];
  /** Per wiel, in de upright: draait de remschijf mee met het rollen van het wiel. */
  discSpinners: Group[];
  /** De DRS-empty uit Blender (draaipunt van de achtervleugel), of null. */
  drsFlap: Object3D | null;
  wheelDims: WheelDimensions;
  /** Positie, schaal en maat per wiel (gedeeld met de physics). */
  wheelLayout: WheelLayout[];
  bodyBounds: Box3;
  /**
   * Wijs de (PMREM) environment map expliciet toe aan alle materialen. Nodig omdat de WebGPU
   * node-materials `envMapIntensity` alleen gebruiken als `material.envMap` gezet is.
   */
  setEnvMap(tex: Texture | null, intensity: number, rotationY?: number): void;
  /** Alleen de sterkte van de eigen envMap (uniform: geen nieuwe shaders). */
  setEnvIntensity(intensity: number): void;
  dispose(): void;
}

/**
 * Bevindingen uit de bestanden (geen correctie nodig, maar wel expliciet gecontroleerd):
 *  - Beide modellen zijn in meters (body 1.98 × 1.34 × 4.94 m, wiel Ø 0.684 m × 0.362 m).
 *  - Up-as = +Y (Blender-exporter zet een +90° X-rotatie op de nodes die Z-up → Y-up omzet).
 *  - Voorkant body = +Z (grille/koplampen op +Z, stuur vóór de stoel).
 *  - Wiel: as langs X, velg/spaken aan de +X-kant, binnenkant band aan de -X-kant; de oorsprong
 *    ligt op de naaf/remschijf. In ons stelsel is +X de linkerkant van de auto → linkerwielen
 *    kunnen zo, de RECHTER wielen worden 180° gedraaid zodat de velg naar buiten wijst.
 *  - Positie en schaal per wiel komen uit computeWheelLayout() (zie config.ts).
 *  - De auto is één export (collectie Auto). Wat in de subcollectie Interior zit telt niet mee
 *    voor de maten en de schaduw, en de ghost laat het weg; de rest is de carrosserie.
 */
const BODY_FIX = { scale: 1, rotationY: 0 };
const WHEEL_FIX = { rimFacesPlusX: true };

/**
 * Normalen: de modellen worden zonder Draco geëxporteerd, met de normalen uit Blender ("Smooth by
 * Angle" + "Weighted Normal"). Die worden gewoon gebruikt. Alleen een mesh zónder normalen krijgt
 * ze hier, gladgemaakt tot deze hoek (graden), net als Blender's Smooth by Angle.
 */
const SMOOTH_ANGLE_DEG = 30;

/** Normalen berekenen met een kniehoek als het bestand ze niet heeft; geeft een geïndexeerde geometrie terug. */
function smoothByAngle(src: BufferGeometry): BufferGeometry {
  if (src.attributes.normal || !src.attributes.position || src.morphAttributes.position) return src;
  const creased = toCreasedNormals(src, (SMOOTH_ANGLE_DEG * Math.PI) / 180);
  const merged = mergeVertices(creased); // dubbele vertices samenvoegen (minder geheugen)
  creased.dispose();
  merged.name = src.name;
  return merged;
}

const TEX_PROPS = ['map', 'normalMap', 'roughnessMap', 'metalnessMap', 'emissiveMap', 'alphaMap', 'clearcoatMap',
  'clearcoatNormalMap', 'clearcoatRoughnessMap', 'transmissionMap', 'specularIntensityMap', 'specularColorMap',
  'sheenColorMap', 'sheenRoughnessMap', 'iridescenceMap', 'thicknessMap', 'anisotropyMap'] as const;
const UV_NAME = (c: number) => (c === 0 ? 'uv' : `uv${c}`);

/**
 * De ambient occlusion is in Blender (Cycles) gebakken op een eigen UV-laag "AO". three.js leest maar
 * vier UV-sets (uv … uv3); heeft een onderdeel er al vier, dan staat de AO-laag als 'texcoord_4' in de
 * geometrie. Die zetten we op een kanaal dat dit materiaal niet gebruikt.
 */
function fixAoChannel(mesh: Mesh, mat: Material) {
  const m = mat as MeshPhysicalMaterial;
  const ao = m.aoMap;
  if (!ao) return;
  // Een materiaal kan op meerdere meshes zitten: het oorspronkelijke kanaal onthouden.
  const srcChannel: number = ao.userData.aoSrcChannel ?? ao.channel;
  if (srcChannel <= 3) return;
  const src = mesh.geometry.getAttribute(`texcoord_${srcChannel}`);
  if (!src) return;
  let free: number | undefined = ao.userData.aoSrcChannel !== undefined ? ao.channel : undefined;
  if (free === undefined) {
    const used = new Set(TEX_PROPS.map((p) => (m[p] as Texture | null | undefined)?.channel).filter((c) => c !== undefined));
    free = [1, 2, 3, 0].find((c) => !used.has(c));
    if (free === undefined) return;
    const tex = ao.clone(); // de texture wordt gedeeld met materialen die de AO op een ander kanaal hebben
    tex.channel = free;
    tex.userData = { aoSrcChannel: srcChannel };
    m.aoMap = tex;
  }
  mesh.geometry.setAttribute(UV_NAME(free), src);
}

export async function loadCarVisual(
  carUrl: string,
  wheelUrl: string,
): Promise<CarVisual> {
  const loader = new GLTFLoader();
  const [carGltf, wheelGltf] = await Promise.all([loader.loadAsync(carUrl), loader.loadAsync(wheelUrl)]);

  const materials = new Set<Material>();
  const smoothed = new Map<BufferGeometry, BufferGeometry>(); // glTF kan geometrie delen tussen meshes
  const register = (obj: Object3D) => {
    obj.traverse((o) => {
      const m = o as Mesh;
      if (!m.isMesh) return;
      let geo = smoothed.get(m.geometry);
      if (!geo) {
        geo = smoothByAngle(m.geometry);
        smoothed.set(m.geometry, geo);
        if (geo !== m.geometry) m.geometry.dispose();
      }
      m.geometry = geo;
      m.receiveShadow = true;
      for (const mat of Array.isArray(m.material) ? m.material : [m.material]) {
        fixAoChannel(m, mat);
        materials.add(mat);
        if (mat.transparent) mat.depthWrite = false;
      }
    });
  };

  // ---- Body ----
  const root = new Group();
  root.name = 'car';
  const body = carGltf.scene;
  const interior = body.getObjectByName(INTERIOR_NODE) ?? null;
  interior?.removeFromParent();
  body.scale.setScalar(BODY_FIX.scale);
  body.rotation.y = BODY_FIX.rotationY;
  register(body);
  root.add(body);
  // Maten (camera) alleen van het exterieur.
  const bodyBounds = new Box3().setFromObject(body);

  // ---- Interieur ----
  if (!interior) console.info(`[overtake] geen '${INTERIOR_NODE}' in ${carUrl}: auto zonder interieur`);
  if (interior) {
    interior.name = 'interior';
    interior.scale.setScalar(BODY_FIX.scale);
    interior.rotation.y = BODY_FIX.rotationY;
    register(interior);
    root.add(interior);
  }

  // ---- Wiel: meten ----
  const wheelSrc = wheelGltf.scene;
  register(wheelSrc);
  const wb = new Box3().setFromObject(wheelSrc);
  const wsize = wb.getSize(new Vector3());
  const wheelDims: WheelDimensions = {
    radius: Math.max(wsize.y, wsize.z) / 2,
    width: wsize.x,
    center: wb.getCenter(new Vector3()),
  };
  // Materialen blijven zoals uit Blender; alleen lampglas wordt bijgesteld (zie materials.ts).
  applyLampMaterials(materials);

  // Als de velg in het bronmodel naar -X zou wijzen, rekenen we in "velg-naar-buiten"-ruimte.
  const outward = WHEEL_FIX.rimFacesPlusX ? 1 : -1;
  const wheelLayout = computeWheelLayout({
    radius: wheelDims.radius,
    width: wheelDims.width,
    centerX: wheelDims.center.x * outward,
  });

  // ---- Remschijven en -klauwen: in het model één mesh voor alle vier; per wiel opsplitsen ----
  root.updateMatrixWorld(true);
  const discs = splitPerWheel(findNode(body, BRAKE_PARTS.discs) as Mesh | undefined);
  const calipers = splitPerWheel(findNode(body, BRAKE_PARTS.calipers) as Mesh | undefined);
  if (!discs || !calipers) console.warn(`[overtake] remschijven/-klauwen niet gevonden in ${carUrl}`);

  // ---- Wiel: 4x clonen ----
  const wheelPivots: Group[] = wheelLayout.map((w: WheelLayout) => {
    const pivot = new Group();
    pivot.name = `wheel_${w.name}`;
    const turn = new Group();
    // Velg moet naar buiten wijzen. Niet spiegelen (dan staat de bandopdruk in spiegelschrift),
    // maar het wiel 180° om de verticale as draaien.
    const rimOutwardIsPlusX = w.side === 'left';
    if (rimOutwardIsPlusX !== WHEEL_FIX.rimFacesPlusX) turn.rotation.y = Math.PI;
    turn.scale.setScalar(w.scale);
    const offset = new Group();
    offset.position.copy(wheelDims.center).negate(); // bandmidden op de pivot
    offset.add(wheelSrc.clone(true)); // materialen/geometrie worden gedeeld
    turn.add(offset);
    pivot.add(turn);
    pivot.position.fromArray(w.rest);
    root.add(pivot);
    return pivot;
  });

  // Schijf en klauw per wiel. De schijf wordt op de wielas gecentreerd (in het model zit hij er een
  // paar mm naast); alleen zijn afstand in X blijft. In het model staan schijf en klauw met ~3,7°
  // camber: de schijf draait daarom om zijn EIGEN as (gemeten), niet om de rechte wielas, anders
  // slingert de rand ±12 mm heen en weer en steekt hij buiten de klauw uit.
  //   upright (veren + sturen) → camber (vaste scheefstand van de schijf) → spinner (rollen) → schijf
  const discSpinners: Group[] = [];
  const uprights = wheelLayout.map((w) => {
    const key = (w.side === 'left' ? 'L' : 'R') + (w.axle === 'front' ? 'F' : 'B');
    const disc = discs?.get(key);
    const caliper = calipers?.get(key);
    const center = disc?.center ?? caliper?.center;
    const upright = new Group();
    upright.name = `upright_${w.name}`;
    upright.position.fromArray(w.rest);
    root.add(upright);
    const camber = new Group();
    camber.name = `discCamber_${w.name}`;
    const spinner = new Group();
    spinner.name = `discSpin_${w.name}`;
    camber.add(spinner);
    upright.add(camber);
    discSpinners.push(spinner);
    if (!center) return upright;
    const dx = center.x - w.rest[0];
    if (caliper) {
      caliper.mesh.geometry.translate(-center.x, -center.y, -center.z);
      caliper.mesh.position.set(dx, 0, 0);
      upright.add(caliper.mesh);
    }
    if (disc) {
      disc.mesh.geometry.translate(-center.x, -center.y, -center.z);
      // schijf rechtzetten (as langs X) en de scheefstand op de camber-groep zetten
      const tilt = new Quaternion().setFromUnitVectors(new Vector3(1, 0, 0), discAxis(disc.mesh.geometry));
      disc.mesh.geometry.applyQuaternion(tilt.clone().invert());
      camber.position.set(dx, 0, 0);
      camber.quaternion.copy(tilt);
      spinner.add(disc.mesh);
    }
    return upright;
  });

  const drsFlap = findNode(body, DRS_NODE) ?? null;
  if (!drsFlap) console.info(`[overtake] geen '${DRS_NODE}' in ${carUrl}: DRS zonder bewegende vleugel`);

  // ---- Schaduwvorm: carrosserie, DRS-klep en per wiel één mesh ----
  const shadowMaterial = new MeshBasicMaterial({ colorWrite: false, depthWrite: false });
  // Beide kanten van elk vlak tellen mee. Zonder dit slaat three.js de kant naar de zon over, en
  // schijnt het licht door de buitenste plaat van de carrosserie heen.
  shadowMaterial.shadowSide = DoubleSide;
  root.updateMatrixWorld(true);
  const shadowMeshes = [
    addShadowMesh(root, [body], shadowMaterial, drsFlap),
    drsFlap && addShadowMesh(drsFlap, [drsFlap], shadowMaterial),
    // De remschijf vult de velg: anders schijnt een lage zon tussen de spaken door.
    ...wheelPivots.map((p, i) => addShadowMesh(p, [p, discSpinners[i]], shadowMaterial)),
  ].filter((m) => !!m);

  return {
    root,
    wheelPivots,
    uprights,
    discSpinners,
    drsFlap,
    wheelDims,
    wheelLayout,
    bodyBounds,
    setEnvMap(tex, intensity, rotationY = 0) {
      for (const mat of materials) {
        const m = mat as MeshPhysicalMaterial;
        m.envMap = tex;
        m.envMapIntensity = intensity;
        m.envMapRotation.set(0, rotationY, 0);
        m.needsUpdate = true;
      }
    },
    setEnvIntensity(intensity) {
      for (const mat of materials) (mat as MeshPhysicalMaterial).envMapIntensity = intensity;
    },
    dispose() {
      for (const m of shadowMeshes) m.geometry.dispose();
      shadowMaterial.dispose();
      const geos = new Set<{ dispose(): void }>();
      for (const s of [root, wheelSrc]) s.traverse((o) => (o as Mesh).isMesh && geos.add((o as Mesh).geometry));
      geos.forEach((g) => g.dispose());
      for (const mat of materials) {
        for (const v of Object.values(mat)) if (v && (v as { isTexture?: boolean }).isTexture) (v as { dispose(): void }).dispose();
        mat.dispose();
      }
    },
  };
}

/** Laag van de schaduwvorm: alleen de schaduwcamera ziet hem, dus in beeld kost hij niets. */
export const SHADOW_LAYER = 1;
/** Naam van alle meshes van de schaduwvorm. */
export const SHADOW_MESH = 'carShadow';

/**
 * Voegt de dichte meshes onder `parts` samen tot één mesh met alleen posities, als kind van `parent`
 * (beweegt dus mee). Zo tekent de schaduwkaart de auto met 6 draw calls. Ruiten laten licht door; het
 * interieur doet niet mee (binnen het silhouet van de carrosserie: minder dan 1% verschil).
 */
function addShadowMesh(parent: Object3D, parts: Object3D[], material: Material, skip: Object3D | null = null): Mesh | null {
  const toParent = new Matrix4().copy(parent.matrixWorld).invert();
  const geos: BufferGeometry[] = [];
  const visit = (o: Object3D) => {
    if (o === skip) return;
    const m = o as Mesh;
    if (m.isMesh && !(Array.isArray(m.material) ? m.material[0] : m.material).transparent) {
      const g = new BufferGeometry();
      const pos = m.geometry.attributes.position;
      g.setAttribute('position', pos.clone());
      g.setIndex(m.geometry.index ? m.geometry.index.clone() : [...Array(pos.count).keys()]);
      geos.push(g.applyMatrix4(new Matrix4().multiplyMatrices(toParent, m.matrixWorld)));
    }
    o.children.forEach(visit);
  };
  parts.forEach(visit);
  const merged = geos.length ? mergeGeometries(geos) : null;
  geos.forEach((g) => g.dispose());
  if (!merged) return null;
  const mesh = new Mesh(merged, material);
  mesh.name = SHADOW_MESH;
  mesh.castShadow = true;
  mesh.layers.set(SHADOW_LAYER);
  parent.add(mesh);
  return mesh;
}

/** Namen in het model: alle remschijven en alle remklauwen, elk als één mesh. */
const BRAKE_PARTS = { discs: 'Brake Discs', calipers: 'Brakes' };
/** Subcollectie van de auto in Blender met alles wat binnen zit. */
const INTERIOR_NODE = 'Interior';
/** Empty in het model waaraan de achtervleugel hangt (draaipunt voor DRS). */
const DRS_NODE = 'DRS';

/** Object op Blender-naam. three.js maakt van spaties in node-namen underscores ("Brake Discs" → "Brake_Discs"). */
function findNode(root: Object3D, name: string) {
  return root.getObjectByName(name) ?? root.getObjectByName(name.replace(/\s+/g, '_'));
}

interface WheelPart {
  mesh: Mesh;
  /** Midden van het onderdeel in model-space (vóór het centreren). */
  center: Vector3;
}

/**
 * Splitst een mesh met vier gelijke onderdelen (één per wiel) op kwadrant: links/rechts (±X) en
 * voor/achter (±Z), gemeten in model-space. Geeft per kwadrant ('LF', 'RF', 'LB', 'RB') een losse
 * mesh met de geometrie in model-space, en haalt het origineel uit de body.
 */
function splitPerWheel(src: Mesh | undefined): Map<string, WheelPart> | null {
  if (!src?.isMesh) return null;
  const geo = src.geometry.clone().applyMatrix4(src.matrixWorld);
  const flat = geo.index ? geo.toNonIndexed() : geo;
  const names = Object.keys(flat.attributes);
  const pos = flat.attributes.position;
  const tris = new Map<string, number[]>();
  for (let t = 0; t < pos.count; t += 3) {
    const cx = pos.getX(t) + pos.getX(t + 1) + pos.getX(t + 2);
    const cz = pos.getZ(t) + pos.getZ(t + 1) + pos.getZ(t + 2);
    const key = (cx > 0 ? 'L' : 'R') + (cz > 0 ? 'F' : 'B');
    let list = tris.get(key);
    if (!list) tris.set(key, (list = []));
    list.push(t);
  }
  const out = new Map<string, WheelPart>();
  for (const [key, list] of tris) {
    const part = new BufferGeometry();
    for (const name of names) {
      const a = flat.attributes[name];
      const size = a.itemSize;
      const arr = new Float32Array(list.length * 3 * size);
      list.forEach((t, j) => {
        for (let v = 0; v < 3; v++) for (let c = 0; c < size; c++) arr[(j * 3 + v) * size + c] = a.getComponent(t + v, c);
      });
      part.setAttribute(name, new BufferAttribute(arr, size));
    }
    part.computeBoundingBox();
    const center = part.boundingBox!.getCenter(new Vector3());
    const mesh = new Mesh(part, src.material);
    mesh.name = `${src.name} ${key}`;
    out.set(key, { mesh, center });
  }
  if (flat !== geo) flat.dispose();
  geo.dispose();
  src.geometry.dispose();
  src.removeFromParent();
  return out;
}

/**
 * As van een remschijf (geometrie gecentreerd rond de oorsprong, ongeveer langs X): vlak door de
 * buitenrand (beide wrijvingsvlakken), kleinste kwadraten x = a + b·y + c·z → normaal (1, -b, -c).
 */
function discAxis(geo: BufferGeometry): Vector3 {
  const p = geo.attributes.position;
  let R = 0;
  for (let i = 0; i < p.count; i++) R = Math.max(R, Math.hypot(p.getY(i), p.getZ(i)));
  // normaalvergelijkingen voor [a, b, c]
  const S = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  const t = [0, 0, 0];
  for (let i = 0; i < p.count; i++) {
    const y = p.getY(i), z = p.getZ(i);
    if (Math.hypot(y, z) < 0.97 * R) continue;
    const f = [1, y, z];
    for (let a = 0; a < 3; a++) {
      t[a] += f[a] * p.getX(i);
      for (let b = 0; b < 3; b++) S[a][b] += f[a] * f[b];
    }
  }
  const det = (M: number[][]) =>
    M[0][0] * (M[1][1] * M[2][2] - M[1][2] * M[2][1]) -
    M[0][1] * (M[1][0] * M[2][2] - M[1][2] * M[2][0]) +
    M[0][2] * (M[1][0] * M[2][1] - M[1][1] * M[2][0]);
  const D = det(S);
  if (Math.abs(D) < 1e-12) return new Vector3(1, 0, 0);
  const col = (c: number) => det(S.map((row, r) => row.map((v, k) => (k === c ? t[r] : v)))) / D;
  return new Vector3(1, -col(1), -col(2)).normalize();
}
