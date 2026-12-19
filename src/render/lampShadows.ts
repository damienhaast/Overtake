/* eslint-disable @typescript-eslint/no-explicit-any */
import {
  Matrix4,
  Mesh,
  PerspectiveCamera,
  Scene,
  Vector2,
  Vector3,
  Vector4,
  WebGLCoordinateSystem,
  type Object3D,
  type RenderTarget,
  type WebGPURenderer,
} from 'three/webgpu';
import { Fn, If, faceDirection, float, mix, normalWorldGeometry, positionWorld, renderGroup, smoothstep, uniform, vec2, vec3, vec4 } from 'three/tsl';
import { TRACK_LIGHTS } from '../config';
import { SHADOW_MESH } from './carModel';
import type { RoofMap } from './roofMap';
import { casterMaterial, circuitCasters, maxShadowSize, rebindShadowMaps, shadowDepthTexture, shadowTarget } from './shadowCasters';
import { gatherShadow } from './shadowFilter';

/**
 * Schaduw van de lichtmasten, in twee soorten:
 *  - circuit: elke lampkop heeft een vast vakje in één grote kaart, één keer getekend bij het laden uit
 *    het geladen model. De camera kijkt vanaf de kop recht omlaag, zodat elke pixel overal op de grond
 *    even groot is (langs de bundel kijken maakt het ver weg juist grof);
 *  - auto: een paar kleine vakjes, elk beeld opnieuw, voor de lampen die de auto het felst raken.
 * Een lamp leest alleen vakjes af; er komen dus geen lampen bij. Per pixel slaat een lamp alles over wat
 * niet nodig is: vlakken van de lamp af, buiten het vakje, en voor de autoschaduw alles ver van de auto.
 */
interface Slot {
  /** Wereld → plek in het eigen vakje (0..1, y omlaag) en diepte; delen door w. */
  matrix: Matrix4;
  /** Vakje in de kaart: hoek (xy) en grootte (zw), 0..1. */
  rect: Vector4;
}

export function createLampShadows(renderer: WebGPURenderer, mainScene: Scene, circuitRoot: Object3D, carRoot: Object3D, roof: RoofMap, heads: { pos: Vector3; dir: Vector3 }[], lampCount: number) {
  const S = TRACK_LIGHTS.shadow;
  const circuitMap = shadowDepthTexture('lampCircuitShadow');
  const carMap = shadowDepthTexture('lampCarShadow');
  const u = (v: any): any => (uniform(v) as any).setGroup(renderGroup);
  const circuitOn = u(0), carOn = u(0);
  /** Pixels van de hele kaart en van één vakje. */
  const circuitSize = u(new Vector2(1, 1)), carSize = u(new Vector2(1, 1));
  const circuitTarget = shadowTarget(renderer, circuitMap);
  const carTarget = shadowTarget(renderer, carMap);
  let baked = false;

  const toSlot = (cam: PerspectiveCamera, out: Matrix4) => {
    const gl = cam.coordinateSystem === WebGLCoordinateSystem;
    out.set(0.5, 0, 0, 0.5, 0, -0.5, 0, 0.5, 0, 0, gl ? 0.5 : 1, gl ? 0.5 : 0, 0, 0, 0, 1)
      .multiply(cam.projectionMatrix)
      .multiply(cam.matrixWorldInverse);
  };
  /** Vakjes in een kaart tekenen: het eerste maakt de kaart leeg. */
  const drawSlots = (target: RenderTarget, scene: Scene, slots: { x: number; y: number; size: number; cam: PerspectiveCamera }[]) => {
    const prev = renderer.getRenderTarget(), autoClear = renderer.autoClear;
    renderer.setRenderTarget(target);
    slots.forEach((s, i) => {
      renderer.autoClear = i === 0;
      target.viewport.set(s.x, s.y, s.size, s.size);
      renderer.render(scene, s.cam);
    });
    renderer.autoClear = autoClear;
    renderer.setRenderTarget(prev);
  };

  // ---- Circuit: één vakje per kop ----
  const circuitSlots: Slot[] = heads.map(() => ({ matrix: new Matrix4(), rect: new Vector4() }));
  function bakeCircuit() {
    const casters = circuitCasters(circuitRoot);
    let floor = Infinity;
    const c = new Vector3();
    for (const m of casters.meshes) {
      if (!m.geometry.boundingBox) m.geometry.computeBoundingBox();
      const { min, max } = m.geometry.boundingBox!;
      for (let i = 0; i < 8; i++)
        floor = Math.min(floor, c.set(i & 1 ? max.x : min.x, i & 2 ? max.y : min.y, i & 4 ? max.z : min.z).applyMatrix4(m.matrixWorld).y);
    }
    const size = maxShadowSize(renderer);
    const grid = Math.ceil(Math.sqrt(heads.length));
    const tile = Math.min(2048, Math.floor(size / grid));
    const total = tile * grid;
    circuitTarget.setSize(total, total);
    rebindShadowMaps(mainScene);
    baked = true;
    const A = S.area;
    const half = (A.ahead + A.behind) / 2;
    const draws = heads.map((h, i) => {
      const y = h.pos.y - floor;
      const cam = new PerspectiveCamera();
      cam.near = 1;
      cam.far = Math.max(2, y + 1);
      // Scheef venster: ver in de richting van de bundel, kort erachter.
      const k = cam.near / Math.max(2, y);
      cam.projectionMatrix.makePerspective(-half * k, half * k, A.ahead * k, -A.behind * k, cam.near, cam.far, (cam.coordinateSystem = renderer.coordinateSystem));
      cam.projectionMatrixInverse.copy(cam.projectionMatrix).invert();
      cam.position.copy(h.pos);
      cam.up.set(h.dir.x, 0, h.dir.z);
      if (cam.up.lengthSq() < 1e-4) cam.up.set(1, 0, 0);
      cam.up.normalize();
      cam.lookAt(c.copy(h.pos).setY(h.pos.y - 1));
      cam.updateMatrixWorld();
      const x = (i % grid) * tile, row = Math.floor(i / grid) * tile;
      toSlot(cam, circuitSlots[i].matrix);
      circuitSlots[i].rect.set(x / total, row / total, tile / total, tile / total);
      return { x, y: row, size: tile, cam };
    });
    drawSlots(circuitTarget, casters.scene, draws);
    circuitSize.value.set(total, tile);
    casters.dispose();
    console.info(`[overtake] lampschaduw circuit: ${heads.length} lampkoppen, ${tile} px elk, ${((2 * half * 100) / tile).toFixed(0)} cm per pixel`);
  }

  // ---- Auto: kopie van zijn schaduwvorm, met de stand van dit beeld ----
  const carScene = new Scene();
  carScene.matrixWorldAutoUpdate = false;
  const carMaterial = casterMaterial();
  const carParts: { from: Object3D; to: Mesh }[] = [];
  carRoot.traverse((o) => {
    if (o.name !== SHADOW_MESH) return;
    const to = new Mesh((o as Mesh).geometry, carMaterial);
    to.matrixAutoUpdate = false;
    to.frustumCulled = false;
    carScene.add(to);
    carParts.push({ from: o, to });
  });
  const carGrid = Math.ceil(Math.sqrt(S.carCount));
  let carTile = 0;
  const cars = Array.from({ length: S.carCount }, (_, i) => ({
    head: -1,
    share: 0,
    cam: new PerspectiveCamera(),
    matrix: new Matrix4(),
    rect: new Vector4((i % carGrid) / carGrid, Math.floor(i / carGrid) / carGrid, 1 / carGrid, 1 / carGrid),
  }));

  // ---- Aflezen, per lamp ----
  const carCenter = u(new Vector3());
  /** Normaal naar de kijker toe (het circuit is dubbelzijdig). */
  const normal: any = normalWorldGeometry.mul(faceDirection);
  const covered = roof.covered();
  const lamps = Array.from({ length: lampCount }, () => ({
    matrix: u(new Matrix4()),
    rect: u(new Vector4()),
    pos: u(new Vector3()),
    carMatrix: u(new Matrix4()),
    carRect: u(new Vector4()),
    /** x = lamp brandt, y = hoeveel de autoschaduw meetelt (0..1). */
    state: u(new Vector2()),
  }));

  /** Plek in het vakje (xy 0..1, z = diepte) en of hij erin valt. */
  const project = (matrix: any, size: any, normalOffset: number) => {
    const h: any = matrix.mul(vec4(positionWorld.add(normal.mul(normalOffset)), 1)).toVar();
    const p: any = h.xyz.div(h.w).toVar();
    const e: any = p.xy.sub(0.5).abs().toVar();
    const edge: any = e.x.max(e.y).toVar();
    return { p, edge, inside: h.w.greaterThan(0).and(edge.lessThan(float(0.5).sub(float(2.5).div(size.y)))).and(p.z.lessThan(1)) };
  };
  const visibility = (l: (typeof lamps)[number]) =>
    Fn(() => {
      // Vlakken van de lamp af krijgen niets: anders glimt gebogen lak aan de donkere kant.
      const lit: any = float(0).toVar();
      If(l.state.x.greaterThan(0).and(normal.dot(l.pos.sub(positionWorld)).greaterThan(0)), () => {
        // Buiten het vakje (lamp ver weg) weten we alleen of er een dak boven zit.
        lit.assign(1);
        If(circuitOn.greaterThan(0), () => {
          const { p, edge, inside } = project(l.matrix, circuitSize, 0.02);
          If(inside, () => {
            const vis = gatherShadow(circuitMap, l.rect.xy.add(p.xy.mul(l.rect.zw)), p.z, vec2(circuitSize.x), false);
            // Naar de rand van het vakje overvloeien: een lange schaduw houdt niet ineens op.
            lit.assign(mix(vis, covered.oneMinus(), smoothstep(0.4, 0.49, edge)));
          }).Else(() => {
            lit.assign(covered.oneMinus());
          });
        });
        If(l.state.y.greaterThan(0).and(lit.greaterThan(0)).and(positionWorld.distance(carCenter).lessThan(S.carReach)), () => {
          const { p, inside } = project(l.carMatrix, carSize, 0.012);
          If(inside, () => {
            const vis = gatherShadow(carMap, l.carRect.xy.add(p.xy.mul(l.carRect.zw)), p.z, vec2(carSize.x), true);
            lit.mulAssign(mix(1, vis, l.state.y));
          });
        });
      });
      return vec3(lit);
    });

  return {
    /** Kleurfactor voor lamp `s`: het deel van zijn licht dat een punt ziet. */
    node: (s: number) => visibility(lamps[s]),
    /** Kop die lamp `s` nu is (-1 = uit). */
    set(s: number, head: number) {
      const l = lamps[s];
      l.state.value.set(head < 0 ? 0 : 1, 0);
      if (head < 0) return;
      l.matrix.value.copy(circuitSlots[head].matrix);
      l.rect.value.copy(circuitSlots[head].rect);
      l.pos.value.copy(heads[head].pos);
      const c = carOn.value ? cars.find((x) => x.head === head) : undefined;
      if (!c) return;
      l.state.value.y = c.share;
      l.carMatrix.value.copy(c.matrix);
      l.carRect.value.copy(c.rect);
    },
    setCircuit(on: boolean) {
      if (on && !baked) bakeCircuit();
      circuitOn.value = on ? 1 : 0;
    },
    /** Autoschaduw: resolutie en zachtheid uit het menu (zelfde regels als de zonneschaduw). Zachter = grotere pixels met een vloeiende rand. */
    setCar(on: boolean, mapSize: number, softness: number) {
      carOn.value = on && carParts.length ? 1 : 0;
      if (!on) for (const c of cars) [c.head, c.share] = [-1, 0];
      // Lampkoppen zijn groot (meters): hun schaduwrand is zachter dan die van de zon, dus minder pixels.
      const tile = Math.round(Math.min(2048, Math.max(128, (mapSize * 0.75) / softness))), total = tile * carGrid;
      if (on && tile !== carTile) {
        carTile = tile;
        carTarget.setSize(total, total);
        rebindShadowMaps(mainScene);
        // Eén keer tekenen: kaart leeg en de shader klaar vóór het rijden.
        drawSlots(carTarget, carScene, [{ x: 0, y: 0, size: tile, cam: cars[0].cam }]);
      }
      carSize.value.set(total, tile);
    },
    /** Elk beeld: `best` = koppen die de auto het felst raken, felste eerst. */
    update(carPos: Vector3, best: number[], dt: number) {
      if (!carOn.value) return;
      carCenter.value.copy(carPos);
      const want = best.slice(0, cars.length);
      const step = dt / S.fadeTime;
      for (const c of cars) {
        if (c.head < 0) continue;
        c.share = want.includes(c.head) ? Math.min(1, c.share + step) : Math.max(0, c.share - step);
        if (c.share === 0) c.head = -1;
      }
      for (const h of want) {
        if (cars.some((c) => c.head === h)) continue;
        const free = cars.find((c) => c.head < 0);
        if (!free) break; // eerst moet een andere schaduw uitfaden
        free.head = h;
        free.share = Math.min(1, step);
      }
      for (const { from, to } of carParts) {
        from.updateWorldMatrix(true, false);
        to.matrixWorld.copy(from.matrixWorld);
      }
      const R = S.carRadius;
      const draws = cars.flatMap((c, i) => {
        if (c.head < 0) return [];
        const pos = heads[c.head].pos;
        const d = Math.max(R * 1.5, pos.distanceTo(carPos));
        c.cam.fov = (2 * Math.atan(R / d) * 180) / Math.PI;
        c.cam.near = Math.max(0.5, d - R * 2);
        c.cam.far = d + 40;
        c.cam.position.copy(pos);
        c.cam.lookAt(carPos);
        c.cam.coordinateSystem = renderer.coordinateSystem;
        c.cam.updateProjectionMatrix();
        c.cam.updateMatrixWorld();
        toSlot(c.cam, c.matrix);
        return [{ x: (i % carGrid) * carTile, y: Math.floor(i / carGrid) * carTile, size: carTile, cam: c.cam }];
      });
      if (draws.length) drawSlots(carTarget, carScene, draws);
    },
    dispose() {
      circuitTarget.dispose();
      carTarget.dispose();
      circuitMap.dispose();
      carMap.dispose();
      carMaterial.dispose();
    },
  };
}
