/* eslint-disable @typescript-eslint/no-explicit-any */
import { Box3, OrthographicCamera, Vector3, type Object3D, type WebGPURenderer } from 'three/webgpu';
import { Fn, If, faceDirection, float, mix, normalWorldGeometry, positionWorld, renderGroup, uniform, vec2 } from 'three/tsl';
import { circuitCasters, shadowDepthTexture, shadowTarget } from './shadowCasters';
import { gatherShadow } from './shadowFilter';

const SIZE = 2048;
/**
 * Gemeten wordt niet op het vlak zelf maar zoveel meter ervoor, in de vrije ruimte. Zo valt de wand van
 * een tunnel tot bovenaan onder het dak, en een losse muur of vangrail niet onder zichzelf.
 */
const OUTWARD = 1.5;
/** Pas iets dat dan nog zoveel meter hoger zit telt als dak. */
const CLEARANCE = 0.5;

export type RoofMap = ReturnType<typeof createRoofMap>;

/**
 * Wat zit er onder een dak (tunnel, overkapping)? Eén kaart van het hele circuit recht van boven, bij het
 * laden getekend uit het model. Daarmee houden daken het licht tegen dat de andere kaarten niet kennen:
 * lichtmasten ver weg en de weerspiegeling van de lucht. Grof (bijna een meter per pixel), zodat het aan
 * de mond van de tunnel geleidelijk donker wordt.
 */
export function createRoofMap(renderer: WebGPURenderer, circuitRoot: Object3D) {
  const depth = shadowDepthTexture('roofMap');
  const target = shadowTarget(renderer, depth);
  const supported = !!(renderer.backend as { isWebGPUBackend?: boolean }).isWebGPUBackend;
  const casters = circuitCasters(circuitRoot);
  const box = new Box3().setFromObject(circuitRoot).expandByScalar(5);
  const size = box.getSize(new Vector3());
  if (supported) {
    const cam = new OrthographicCamera(-size.x / 2, size.x / 2, size.z / 2, -size.z / 2, 0, size.y);
    cam.position.set((box.min.x + box.max.x) / 2, box.max.y, (box.min.z + box.max.z) / 2);
    cam.up.set(0, 0, -1);
    cam.lookAt(cam.position.x, box.min.y, cam.position.z);
    cam.updateMatrixWorld();
    target.setSize(SIZE, SIZE);
    const prev = renderer.getRenderTarget();
    renderer.setRenderTarget(target);
    renderer.render(casters.scene, cam);
    renderer.setRenderTarget(prev);
  }
  casters.dispose();
  const min: any = (uniform(new Vector3(box.min.x, box.max.y, box.min.z)) as any).setGroup(renderGroup);
  const span: any = (uniform(size) as any).setGroup(renderGroup);

  return {
    /** 0 = open lucht, 1 = onder een dak; per pixel. */
    covered: (): any =>
      Fn(() => {
        const out: any = float(0).toVar();
        if (!supported) return out;
        const p: any = positionWorld.add(normalWorldGeometry.mul(faceDirection).mul(OUTWARD)).toVar();
        const uv: any = vec2(p.x.sub(min.x), p.z.sub(min.z)).div(vec2(span.x, span.z)).toVar();
        If(uv.x.greaterThan(0).and(uv.x.lessThan(1)).and(uv.y.greaterThan(0)).and(uv.y.lessThan(1)), () => {
          const z = min.y.sub(p.y.add(CLEARANCE)).div(span.y);
          out.assign(gatherShadow(depth, uv, z, vec2(SIZE), true).oneMinus());
        });
        return out;
      })().context({ getUV: null, getTextureLevel: null }),
    /** Omgevingslicht `sky`, onder een dak vervangen door een restje daarvan plus het licht `inside` (vec3). */
    skyLight(sky: any, inside: any): any {
      return mix(sky, sky.mul(0.15).add(inside), this.covered());
    },
    dispose() {
      target.dispose();
      depth.dispose();
    },
  };
}
