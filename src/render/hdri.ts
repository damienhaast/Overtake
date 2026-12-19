import {
  DataTexture,
  DataUtils,
  EquirectangularReflectionMapping,
  FloatType,
  HalfFloatType,
  LinearFilter,
  RGBAFormat,
  Vector3,
  type Texture,
} from 'three/webgpu';
import { HDRLoader } from 'three/addons/loaders/HDRLoader.js';

/**
 * Een HDRI-foto van de lucht, geanalyseerd zodat de rest van de belichting erbij klopt:
 *  - `background`: de volledige foto (met zon) als achtergrond
 *  - `environment`: een kleinere versie zónder zon en met een grijze, door zon en lucht verlichte
 *    grond eronder; daaruit komt het omgevingslicht (de zon zelf doet het directe licht)
 *  - `sunDir` / `sunIrradiance`: richting en sterkte van de zon in de foto (zelfde eenheden als de
 *    foto), zodat het directionele licht precies zo fel is als de zon die je ziet
 */
export interface Hdri {
  background: Texture;
  environment: Texture;
  /** Richting naar de zon (wereld, zonder rotatie). */
  sunDir: Vector3;
  /** Instraling van de zon loodrecht op de stralen (Σ L·dΩ over de zonneschijf). */
  sunIrradiance: number;
  /** Instraling van de lucht (zonder zon) op een horizontaal vlak. */
  skyIrradiance: number;
  /** Gemiddelde kleur van de lucht vlak boven de horizon (0–8°, zonder zon): kleur van de haze. */
  horizon: [number, number, number];
  dispose(): void;
}

/** Hoek rond de zon die als "zon" telt en de ring daarbuiten voor de luchthelderheid (graden). */
const SUN_RADIUS = 2.5;
const RING = [3.5, 6];
const ENV_W = 1024, ENV_H = 512;

const lum = (d: Float32Array, i: number) => 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2];

/** @param groundAlbedo Albedo van de egale grond onder de lucht in de omgevingskaart. */
export async function loadHdri(url: string, groundAlbedo: number): Promise<Hdri> {
  const loader = new HDRLoader();
  loader.setDataType(FloatType); // de zon past niet in half-float (max 65504): eerst exact analyseren
  const tex = (await loader.loadAsync(url)) as DataTexture;
  const W = tex.image.width, H = tex.image.height;
  const src = tex.image.data as Float32Array;

  // Pixel (rij r, kolom c) → richting. Rij 0 = bovenkant (flipY), volgens three.js' equirectUV:
  // u = atan2(z, x)/2π + 0.5, v = asin(y)/π + 0.5.
  const elOf = (r: number) => (0.5 - (r + 0.5) / H) * Math.PI;
  const azOf = (c: number) => ((c + 0.5) / W - 0.5) * 2 * Math.PI;
  const dirOf = (r: number, c: number, out: Vector3) => {
    const el = elOf(r), az = azOf(c);
    return out.set(Math.cos(az) * Math.cos(el), Math.sin(el), Math.sin(az) * Math.cos(el));
  };
  const dOmega = (r: number) => ((2 * Math.PI) / W) * (Math.PI / H) * Math.cos(elOf(r));

  // ---- Zon zoeken: felste pixel in de bovenste helft ----
  let best = -1, bestI = 0;
  for (let r = 0; r < H / 2; r++) {
    for (let c = 0; c < W; c++) {
      const i = (r * W + c) * 4;
      const l = lum(src, i);
      if (l > best) {
        best = l;
        bestI = i / 4;
      }
    }
  }
  const sunDir = dirOf(Math.floor(bestI / W), bestI % W, new Vector3());

  // ---- Lucht rond de zon (ring) en zon-instraling boven die lucht ----
  const cosSun = Math.cos((SUN_RADIUS * Math.PI) / 180);
  const cosRing0 = Math.cos((RING[0] * Math.PI) / 180), cosRing1 = Math.cos((RING[1] * Math.PI) / 180);
  const v = new Vector3();
  const ring = [0, 0, 0];
  let ringN = 0;
  const rowMin = Math.max(0, Math.floor(((0.5 - (Math.asin(sunDir.y) + 0.12) / Math.PI)) * H));
  const rowMax = Math.min(H - 1, Math.ceil(((0.5 - (Math.asin(sunDir.y) - 0.12) / Math.PI)) * H));
  for (let r = rowMin; r <= rowMax; r++) {
    for (let c = 0; c < W; c++) {
      const d = dirOf(r, c, v).dot(sunDir);
      if (d < cosRing0 && d > cosRing1) {
        const i = (r * W + c) * 4;
        ring[0] += src[i];
        ring[1] += src[i + 1];
        ring[2] += src[i + 2];
        ringN++;
      }
    }
  }
  for (let k = 0; k < 3; k++) ring[k] /= Math.max(1, ringN);
  const ringLum = 0.2126 * ring[0] + 0.7152 * ring[1] + 0.0722 * ring[2];
  let sunIrradiance = 0;
  const isSun = (r: number, c: number) => dirOf(r, c, v).dot(sunDir) > cosSun;
  for (let r = rowMin; r <= rowMax; r++) {
    for (let c = 0; c < W; c++) {
      if (!isSun(r, c)) continue;
      sunIrradiance += Math.max(0, lum(src, (r * W + c) * 4) - ringLum) * dOmega(r);
    }
  }

  // ---- Horizon: gemiddelde lucht 0–8° boven de horizon, zonder de zon ----
  const horizon: [number, number, number] = [0, 0, 0];
  {
    let n = 0;
    const r0 = Math.floor((0.5 - (8 * Math.PI) / 180 / Math.PI) * H), r1 = Math.floor(H / 2) - 1;
    for (let r = r0; r <= r1; r++) {
      for (let c = 0; c < W; c += 2) {
        if (dirOf(r, c, v).dot(sunDir) > cosRing1) continue;
        const i = (r * W + c) * 4;
        horizon[0] += src[i];
        horizon[1] += src[i + 1];
        horizon[2] += src[i + 2];
        n++;
      }
    }
    for (let k = 0; k < 3; k++) horizon[k] /= Math.max(1, n);
  }

  // ---- Omgevingskaart: verkleind, zon vervangen door de ringkleur, grond eronder ----
  const env = new Float32Array(ENV_W * ENV_H * 4);
  const fx = W / ENV_W, fy = H / ENV_H;
  let skyIrradiance = 0;
  for (let y = 0; y < ENV_H / 2; y++) {
    for (let x = 0; x < ENV_W; x++) {
      let r = 0, g = 0, b = 0, n = 0;
      for (let sy = 0; sy < fy; sy++) {
        for (let sx = 0; sx < fx; sx++) {
          const R = Math.floor(y * fy + sy), C = Math.floor(x * fx + sx);
          const i = (R * W + C) * 4;
          if (dirOf(R, C, v).dot(sunDir) > cosSun) {
            r += ring[0];
            g += ring[1];
            b += ring[2];
          } else {
            r += src[i];
            g += src[i + 1];
            b += src[i + 2];
          }
          n++;
        }
      }
      const o = (y * ENV_W + x) * 4;
      env[o] = r / n;
      env[o + 1] = g / n;
      env[o + 2] = b / n;
      env[o + 3] = 1;
      const el = (0.5 - (y + 0.5) / ENV_H) * Math.PI;
      const dO = ((2 * Math.PI) / ENV_W) * (Math.PI / ENV_H) * Math.cos(el);
      if (el > 0) skyIrradiance += lum(env, o) * Math.sin(el) * dO;
    }
  }
  // Grond: diffuus (Lambert) verlicht door zon en lucht: L = albedo · E / π.
  const groundL = (groundAlbedo * (sunIrradiance * Math.max(0, sunDir.y) + skyIrradiance)) / Math.PI;
  for (let y = ENV_H / 2; y < ENV_H; y++) {
    for (let x = 0; x < ENV_W; x++) {
      const o = (y * ENV_W + x) * 4;
      env[o] = env[o + 1] = env[o + 2] = groundL;
      env[o + 3] = 1;
    }
  }

  // ---- Naar half-float voor de GPU (filterbaar op alle WebGPU-apparaten) ----
  const toHalf = (f: Float32Array) => {
    const h = new Uint16Array(f.length);
    for (let i = 0; i < f.length; i++) h[i] = DataUtils.toHalfFloat(Math.min(f[i], 65504));
    return h;
  };
  tex.image.data = toHalf(src) as unknown as Float32Array;
  tex.type = HalfFloatType;
  tex.mapping = EquirectangularReflectionMapping;
  tex.needsUpdate = true;

  const envTex = new DataTexture(toHalf(env), ENV_W, ENV_H, RGBAFormat, HalfFloatType);
  envTex.flipY = true;
  envTex.mapping = EquirectangularReflectionMapping;
  envTex.minFilter = envTex.magFilter = LinearFilter;
  envTex.colorSpace = tex.colorSpace;
  envTex.needsUpdate = true;

  console.info(
    `[overtake] HDRI: zon op ${((Math.asin(sunDir.y) * 180) / Math.PI).toFixed(1)}°, ` +
      `E_zon ${sunIrradiance.toFixed(0)}, E_lucht ${skyIrradiance.toFixed(1)} (verhouding ${(sunIrradiance * sunDir.y / skyIrradiance).toFixed(1)}:1)`,
  );

  return {
    background: tex,
    environment: envTex,
    sunDir,
    sunIrradiance,
    skyIrradiance,
    horizon,
    dispose() {
      tex.dispose();
      envTex.dispose();
    },
  };
}
