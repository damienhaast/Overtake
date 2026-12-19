import {
  DepthTexture,
  DoubleSide,
  LessEqualCompare,
  LinearFilter,
  Mesh,
  MeshBasicMaterial,
  RedFormat,
  RenderTarget,
  Scene,
  UnsignedShortType,
  type Material,
  type MeshStandardMaterial,
  type Object3D,
  type WebGPURenderer,
} from 'three/webgpu';

/**
 * Helling-afhankelijke marge (texels): een vlak werpt geen schaduw op zichzelf, ook niet bij schuin
 * licht. Hoger (2) gaf een kartelrandje licht onder het tunnelplafond, lager (1) strepen op muren.
 */
const BIAS = { side: DoubleSide, polygonOffset: true, polygonOffsetFactor: 1.4, polygonOffsetUnits: 1 };

/** Materiaal dat alleen voor de diepte wordt getekend, beide kanten van elk vlak. */
export const casterMaterial = () => new MeshBasicMaterial(BIAS);

/**
 * Alles in het geladen circuit dat schaduw werpt: dezelfde geometrie met een diepte-materiaal. Niets is
 * op naam geregeld, dus een nieuwe export uit Blender klopt vanzelf. Doorzichtige materialen met een
 * plaatje (bomen) werpen schaduw waar het plaatje dekt; fijn gaas valt weg.
 */
export function circuitCasters(circuitRoot: Object3D) {
  circuitRoot.updateMatrixWorld(true);
  const solid = casterMaterial();
  const cutouts = new Map<Material, MeshBasicMaterial>();
  const materialFor = (m: MeshStandardMaterial): MeshBasicMaterial | null => {
    if (!m.transparent && !m.alphaTest) return solid;
    if (!m.map) return m.opacity >= 0.5 ? solid : null;
    let c = cutouts.get(m);
    if (!c) cutouts.set(m, (c = new MeshBasicMaterial({ ...BIAS, map: m.map, alphaTest: 0.5 })));
    return c;
  };
  const scene = new Scene();
  scene.matrixWorldAutoUpdate = false;
  const meshes: Mesh[] = [];
  circuitRoot.traverse((o) => {
    const m = o as Mesh;
    if (!m.isMesh) return;
    const mat = materialFor((Array.isArray(m.material) ? m.material[0] : m.material) as MeshStandardMaterial);
    if (!mat) return;
    const c = new Mesh(m.geometry, mat);
    c.matrixAutoUpdate = false;
    c.matrixWorld.copy(m.matrixWorld);
    c.frustumCulled = false;
    scene.add(c);
    meshes.push(c);
  });
  return {
    scene,
    meshes,
    dispose() {
      solid.dispose();
      for (const c of cutouts.values()) c.dispose();
    },
  };
}

/** Dieptetexture die de shader met een diepte kan vergelijken (zachte rand per monster). */
export function shadowDepthTexture(name: string) {
  const depth = new DepthTexture(1, 1, UnsignedShortType);
  depth.name = name;
  depth.compareFunction = LessEqualCompare;
  depth.minFilter = depth.magFilter = LinearFilter;
  return depth;
}

/**
 * Doel voor een schaduwkaart, meteen op de videokaart gezet (1 × 1). Dat moet vóór het eerste beeld: de
 * shaders koppelen de kaart dan al, ook als de schaduw pas later wordt aangezet of getekend.
 */
export function shadowTarget(renderer: WebGPURenderer, depth: DepthTexture) {
  const target = new RenderTarget(1, 1, { format: RedFormat, depthTexture: depth, generateMipmaps: false });
  target.texture.name = `${depth.name}Color`;
  renderer.initRenderTarget(target);
  return target;
}

/**
 * Aanroepen nadat een schaduwkaart een andere grootte kreeg (= een nieuwe texture). three.js werkt
 * stilstaande objecten niet bij en zou de oude, weggegooide kaart blijven gebruiken (bevroren beeld).
 * De hele scene een duizendste millimeter verschuiven laat elk object één keer opnieuw koppelen.
 */
export function rebindShadowMaps(scene: Scene) {
  scene.position.y = (scene.position.y + 1e-6) % 1e-4; // doortellen: twee wissels in één beeld heffen elkaar niet op
}

/** Grootste schaduwkaart die deze videokaart aankan (px), hooguit 8192. */
export const maxShadowSize = (renderer: WebGPURenderer) =>
  Math.min(8192, (renderer.backend as unknown as { device?: GPUDevice }).device?.limits.maxTextureDimension2D ?? 4096);
