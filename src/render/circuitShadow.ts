/* eslint-disable @typescript-eslint/no-explicit-any */
import {
  Matrix4,
  OrthographicCamera,
  Vector2,
  Vector3,
  WebGLCoordinateSystem,
  type Object3D,
  type Scene,
  type WebGPURenderer,
} from 'three/webgpu';
import { Fn, positionWorld, renderGroup, uniform, vec3, vec4 } from 'three/tsl';
import { circuitCasters, maxShadowSize, rebindShadowMaps, shadowDepthTexture, shadowTarget } from './shadowCasters';
import { softShadow } from './shadowFilter';

/**
 * Zonneschaduw van het hele circuit in één kaart. Zon en circuit staan stil, dus de kaart wordt één
 * keer getekend (bij het laden, of als de zon in het menu verschuift); tijdens het rijden kost hij
 * alleen het aflezen.
 *
 * De kaart komt uit het geladen model (shadowCasters.ts) en past zich aan de afmetingen aan.
 */
export function createCircuitShadow(renderer: WebGPURenderer, scene: Scene, circuitRoot: Object3D) {
  const casters = circuitCasters(circuitRoot);
  const corners: Vector3[] = [];
  for (const m of casters.meshes) {
    if (!m.geometry.boundingBox) m.geometry.computeBoundingBox();
    const { min, max } = m.geometry.boundingBox!;
    for (let i = 0; i < 8; i++)
      corners.push(new Vector3(i & 1 ? max.x : min.x, i & 2 ? max.y : min.y, i & 4 ? max.z : min.z).applyMatrix4(m.matrixWorld));
  }

  const cam = new OrthographicCamera();
  const depth = shadowDepthTexture('circuitShadow');
  const target = shadowTarget(renderer, depth);

  const toMap = uniform(new Matrix4()).setGroup(renderGroup);
  const stepUv = uniform(new Vector2()).setGroup(renderGroup);
  const enabled = uniform(0).setGroup(renderGroup);

  /** Richting en uitsnede: draai het beeld zo dat het circuit er met zo min mogelijk lege ruimte in past. */
  function aim(sunDir: Vector3) {
    const side = new Vector3(), up = new Vector3();
    const helper = Math.abs(sunDir.y) > 0.99 ? new Vector3(1, 0, 0) : new Vector3(0, 1, 0);
    const s0 = new Vector3().crossVectors(helper, sunDir).normalize();
    const u0 = new Vector3().crossVectors(sunDir, s0);
    const range = (axis: Vector3) => {
      let lo = Infinity, hi = -Infinity;
      for (const c of corners) {
        const d = c.dot(axis);
        lo = Math.min(lo, d);
        hi = Math.max(hi, d);
      }
      return [lo, hi];
    };
    let best = Infinity, angle = 0;
    for (let a = 0; a < 180; a += 3) {
      const r = (a * Math.PI) / 180;
      side.copy(s0).multiplyScalar(Math.cos(r)).addScaledVector(u0, Math.sin(r));
      up.crossVectors(sunDir, side);
      const [x0, x1] = range(side), [y0, y1] = range(up);
      // Scherpte hangt af van de langste zijde, geheugen van de oppervlakte.
      const cost = Math.max(x1 - x0, y1 - y0) ** 2 + (x1 - x0) * (y1 - y0);
      if (cost < best) [best, angle] = [cost, r];
    }
    side.copy(s0).multiplyScalar(Math.cos(angle)).addScaledVector(u0, Math.sin(angle));
    up.crossVectors(sunDir, side);
    const [x0, x1] = range(side), [y0, y1] = range(up), [z0, z1] = range(sunDir);
    const M = 2; // m rand
    cam.position.set(0, 0, 0).addScaledVector(side, (x0 + x1) / 2).addScaledVector(up, (y0 + y1) / 2).addScaledVector(sunDir, z1 + M);
    cam.up.copy(up);
    cam.lookAt(new Vector3().copy(cam.position).sub(sunDir));
    cam.right = (x1 - x0) / 2 + M;
    cam.top = (y1 - y0) / 2 + M;
    cam.left = -cam.right;
    cam.bottom = -cam.top;
    cam.near = 0;
    cam.far = z1 - z0 + 2 * M;
    cam.updateMatrixWorld();
  }

  function bake(sunDir: Vector3) {
    aim(sunDir);
    const size = maxShadowSize(renderer);
    const texel = (2 * Math.max(cam.right, cam.top)) / size;
    const w = Math.ceil((2 * cam.right) / texel), h = Math.ceil((2 * cam.top) / texel);
    target.setSize(w, h);
    rebindShadowMaps(scene);

    const prev = renderer.getRenderTarget();
    renderer.setRenderTarget(target);
    renderer.render(casters.scene, cam);
    renderer.setRenderTarget(prev);

    // Wereld → plek in de kaart (0..1, y omlaag) en diepte (0..1).
    const gl = cam.coordinateSystem === WebGLCoordinateSystem;
    toMap.value
      .set(0.5, 0, 0, 0.5, 0, -0.5, 0, 0.5, 0, 0, gl ? 0.5 : 1, gl ? 0.5 : 0, 0, 0, 0, 1)
      .multiply(cam.projectionMatrix)
      .multiply(cam.matrixWorldInverse);
    stepUv.value.set(0.6 / w, 0.6 / h);
    console.info(`[overtake] circuitschaduw: ${w} × ${h} px, ${(texel * 100).toFixed(0)} cm per pixel, ${casters.meshes.length} onderdelen`);
  }

  const bakedFor = new Vector3();
  let on = false;
  const sunDir = new Vector3();
  const refresh = () => {
    if (on && sunDir.lengthSq() > 0 && bakedFor.distanceToSquared(sunDir) > 1e-10) {
      bake(sunDir);
      bakedFor.copy(sunDir);
    }
    enabled.value = on ? 1 : 0;
  };

  return {
    /** Deel van de zon dat een punt ziet (0..1), per pixel. */
    node: Fn(() => {
      const p: any = toMap.mul(vec4(positionWorld, 1)).xyz.toVar();
      return vec3(softShadow(depth, p, stepUv, enabled.greaterThan(0)));
    })(),
    setEnabled(v: boolean) {
      on = v;
      refresh();
    },
    /** Richting naar de zon; tekent de kaart alleen opnieuw als die veranderd is. */
    setSun(dir: Vector3) {
      sunDir.copy(dir).normalize();
      refresh();
    },
    dispose() {
      target.dispose();
      depth.dispose();
      casters.dispose();
    },
  };
}
