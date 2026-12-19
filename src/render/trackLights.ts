import {
  DataTexture,
  HalfFloatType,
  IESSpotLight,
  LinearFilter,
  MathUtils,
  RedFormat,
  Vector3,
  DataUtils,
  type Material,
  type Mesh,
  type MeshStandardMaterial,
  type Object3D,
  type Scene,
  type WebGPURenderer,
} from 'three/webgpu';
import { TRACK_LIGHTS } from '../config';
import { createLampShadows } from './lampShadows';
import type { RoofMap } from './roofMap';

/**
 * Circuitverlichting uit het model: de lichtmasten (node LAMPS) en hun lampkoppen (node EMISSION,
 * lichtgevend materiaal). 's Nachts gloeien de lampkoppen (bloom) en schijnen ze op de baan; overdag
 * zijn ze uit.
 *
 * De lampkoppen worden uit de geometrie gehaald: aaneengesloten lichtvlakken (binnen een paar meter)
 * vormen één kop; positie = midden van het vlak, richting = gemiddelde normaal.
 *
 * Licht zoals een echte schijnwerper (IES-lichtverdeling, zie floodlightProfile): opzij van de as
 * straalt de kop méér licht uit, precies zoveel als nodig om de grotere afstand (kwadratenwet) en de
 * schuinere inval te compenseren. Zo geeft elke mast een egaal veld in plaats van een felle vlek eronder.
 *
 * Elke kop heeft een eigen lamp op een vaste plek (bij meer koppen dan lampen: de dichtstbijzijnde,
 * die op hun plek blijven zolang ze in de set zitten). Schaduw: zie lampShadows.ts.
 */
export function createTrackLights(renderer: WebGPURenderer, scene: Scene, circuitRoot: Object3D, carRoot: Object3D, roof: RoofMap, night: boolean) {
  const bulbs: Mesh[] = [];
  circuitRoot.traverse((o) => {
    if ((o as Mesh).isMesh && o.name.toUpperCase().includes('EMISSION')) bulbs.push(o as Mesh);
  });
  for (const m of bulbs) {
    for (const mat of ([] as Material[]).concat(m.material)) {
      const sm = mat as MeshStandardMaterial;
      sm.emissiveIntensity = night ? TRACK_LIGHTS.bulbBrightness : 0;
      sm.toneMapped = true;
    }
  }
  if (!night || !bulbs.length) return { heads: 0, positions: [] as Vector3[], setStrength(_k: number) {}, setCircuitShadow(_on: boolean) {}, setShadows(_on: boolean, _size: number, _softness: number) {}, update() {}, dispose() {} };

  const T = TRACK_LIGHTS;
  const heads = findHeads(bulbs);
  const lightPos = heads.map((h) => ({ pos: h.pos.clone().addScaledVector(h.dir, T.lightOffset), dir: h.dir }));
  const shadows = createLampShadows(renderer, scene, circuitRoot, carRoot, roof, lightPos, Math.min(T.lightCount, heads.length));
  console.info(`[overtake] circuitverlichting: ${heads.length} lampkoppen`);
  const profile = floodlightProfile();

  const make = (_: unknown, s: number) => {
    const l = new IESSpotLight(T.color, 0, T.range, MathUtils.degToRad(89), 0, 2);
    l.iesMap = profile;
    // De WebGL-terugval kent de snelle vergelijking niet: daar geen lampschaduw.
    if ((renderer.backend as { isWebGPUBackend?: boolean }).isWebGPUBackend) (l as unknown as { colorNode: unknown }).colorNode = shadows.node(s);
    scene.add(l, l.target);
    return l;
  };
  const place = (l: IESSpotLight, h: Head) => {
    l.position.copy(h.pos).addScaledVector(h.dir, T.lightOffset); // = lightPos
    l.target.position.copy(l.position).addScaledVector(h.dir, 40);
    l.updateMatrixWorld();
    l.target.updateMatrixWorld();
  };

  const lamps = Array.from({ length: Math.min(T.lightCount, heads.length) }, make);
  /** Kop per lamp (-1 = vrij). */
  const lampHead = new Int32Array(lamps.length).fill(-1);
  const dist = new Float32Array(heads.length);
  const order = heads.map((_, i) => i);
  const want = new Set<number>();
  const toCar = new Vector3();
  const score = new Float32Array(heads.length);
  let last = performance.now();
  /** Hoeveel licht een kop op de grond bij de auto geeft (zelfde verdeling als floodlightProfile). */
  const lightOnCar = (i: number, carPos: Vector3) => {
    toCar.copy(carPos).sub(lightPos[i].pos);
    const d = Math.max(1, toCar.length());
    const cos = toCar.dot(heads[i].dir) / d;
    const edge = MathUtils.smoothstep(cos, Math.cos(MathUtils.degToRad(T.profile.beamAngle + T.profile.beamFade)), Math.cos(MathUtils.degToRad(T.profile.beamAngle)));
    return (headIntensity(i) * edge * Math.min(T.profile.maxGain, 1 / Math.max(0.01, cos) ** 3) * Math.max(0, -toCar.y / d)) / (d * d);
  };
  /** Instelling (menu): × de lichtsterkte van alle lampen. */
  let strength = 1;

  /** Lichtsterkte van een kop bij de auto: kleiner bij de rand van het bereik (geen zichtbare wissel). */
  const headIntensity = (i: number) => {
    const t = MathUtils.clamp((dist[i] - T.fadeStart) / (T.fadeEnd - T.fadeStart), 0, 1);
    return strength * T.intensity * heads[i].size * (1 - t * t * (3 - 2 * t));
  };

  return {
    heads: heads.length,
    /** Posities van de lampkoppen (debug). */
    positions: heads.map((h) => h.pos),
    /** Lichtsterkte van de masten (× standaard); werkt bij de volgende update. */
    setStrength(k: number) {
      strength = k;
    },
    /** Schaduw van het circuit onder de lampen (menu). */
    setCircuitShadow(on: boolean) {
      shadows.setCircuit(on);
    },
    /** Schaduw van de auto onder de lampen (menu). */
    setShadows(on: boolean, mapSize: number, softness: number) {
      shadows.setCar(on, mapSize, softness);
    },
    update(carPos: Vector3) {
      for (let i = 0; i < heads.length; i++) dist[i] = heads[i].pos.distanceTo(carPos);
      // De dichtstbijzijnde koppen, elk op een vaste lamp.
      order.sort((a, b) => dist[a] - dist[b]);
      want.clear();
      for (let k = 0; k < lamps.length; k++) want.add(order[k]);
      for (let s = 0; s < lamps.length; s++) if (lampHead[s] >= 0 && !want.has(lampHead[s])) lampHead[s] = -1;
      for (const i of want) {
        if (lampHead.includes(i)) continue;
        const s = lampHead.indexOf(-1);
        lampHead[s] = i;
        place(lamps[s], heads[i]);
      }
      const now = performance.now();
      const best: number[] = [];
      for (const i of want) if ((score[i] = lightOnCar(i, carPos)) > 0) best.push(i);
      best.sort((a, b) => score[b] - score[a]);
      shadows.update(carPos, best, Math.min(0.1, (now - last) / 1000));
      last = now;
      for (let s = 0; s < lamps.length; s++) {
        lamps[s].intensity = lampHead[s] < 0 ? 0 : headIntensity(lampHead[s]);
        shadows.set(s, lampHead[s]);
      }
    },
    dispose() {
      shadows.dispose();
      for (const l of lamps) {
        scene.remove(l, l.target);
        l.dispose();
      }
      profile.dispose();
    },
  };
}

/**
 * Lichtverdeling van een schijnwerper (IES-kaart: relatieve lichtsterkte tegen de hoek met de as,
 * 0–180°). Een gewone spot is in het midden het felst; een schijnwerper voor sportvelden juist niet:
 * op een vlak op afstand h onder de lamp is de verlichtingssterkte E = I·cos³θ / h², dus I ∝ 1/cos³θ
 * geeft overal dezelfde E. Begrensd (maxGain) en daarbuiten een zachte afsnijding: de kap houdt
 * strooilicht omhoog tegen.
 */
function floodlightProfile() {
  const { beamAngle, beamFade, maxGain } = TRACK_LIGHTS.profile;
  const W = 180;
  const data = new Uint16Array(W);
  for (let x = 0; x < W; x++) {
    const deg = ((x + 0.5) / W) * 180;
    const c = Math.cos(MathUtils.degToRad(Math.min(deg, 89)));
    const gain = Math.min(maxGain, 1 / (c * c * c));
    const t = MathUtils.clamp((deg - beamAngle) / beamFade, 0, 1);
    const edge = 1 - t * t * (3 - 2 * t);
    data[x] = DataUtils.toHalfFloat(gain * edge);
  }
  const tex = new DataTexture(data, W, 1, RedFormat, HalfFloatType);
  tex.minFilter = tex.magFilter = LinearFilter;
  tex.needsUpdate = true;
  return tex;
}

interface Head {
  pos: Vector3;
  dir: Vector3;
  /** Lichtgevend oppervlak t.o.v. een volle kop (15 m²), max 1. */
  size: number;
}

/** Lampkoppen uit de lichtgevende driehoeken (wereldcoördinaten). */
function findHeads(meshes: Mesh[]): Head[] {
  type Acc = { c: Vector3; n: Vector3; a: number; ref: Vector3 };
  const acc: Acc[] = [];
  const grid = new Map<string, Acc[]>();
  const CELL = TRACK_LIGHTS.headMergeDistance;
  const key = (x: number, z: number) => `${Math.floor(x / CELL)},${Math.floor(z / CELL)}`;
  const a = new Vector3(), b = new Vector3(), c = new Vector3(), ab = new Vector3(), ac = new Vector3(), n = new Vector3(), m = new Vector3();
  for (const mesh of meshes) {
    mesh.updateWorldMatrix(true, false);
    const pos = mesh.geometry.attributes.position;
    const idx = mesh.geometry.index;
    const count = idx ? idx.count : pos.count;
    for (let i = 0; i < count; i += 3) {
      const ia = idx ? idx.getX(i) : i, ib = idx ? idx.getX(i + 1) : i + 1, ic = idx ? idx.getX(i + 2) : i + 2;
      a.fromBufferAttribute(pos, ia).applyMatrix4(mesh.matrixWorld);
      b.fromBufferAttribute(pos, ib).applyMatrix4(mesh.matrixWorld);
      c.fromBufferAttribute(pos, ic).applyMatrix4(mesh.matrixWorld);
      n.crossVectors(ab.subVectors(b, a), ac.subVectors(c, a));
      const area = n.length() / 2;
      if (area < 1e-6) continue;
      n.normalize();
      if (n.y > -0.2) continue; // alleen vlakken die (schuin) naar beneden schijnen
      m.copy(a).add(b).add(c).divideScalar(3);
      // bij een bestaande kop in de buurt voegen
      let hit: Acc | undefined;
      const gx = Math.floor(m.x / CELL), gz = Math.floor(m.z / CELL);
      for (let dx = -1; dx <= 1 && !hit; dx++)
        for (let dz = -1; dz <= 1 && !hit; dz++)
          for (const h of grid.get(`${gx + dx},${gz + dz}`) ?? [])
            if (h.ref.distanceTo(m) < CELL) { hit = h; break; }
      if (!hit) {
        hit = { c: new Vector3(), n: new Vector3(), a: 0, ref: m.clone() };
        acc.push(hit);
        const k = key(m.x, m.z);
        grid.set(k, [...(grid.get(k) ?? []), hit]);
      }
      hit.c.addScaledVector(m, area);
      hit.n.addScaledVector(n, area);
      hit.a += area;
    }
  }
  return acc
    .filter((h) => h.a >= TRACK_LIGHTS.minHeadArea)
    .map((h) => ({ pos: h.c.divideScalar(h.a), dir: h.n.normalize(), size: Math.min(1, h.a / 15) }));
}
