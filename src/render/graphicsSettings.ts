import type { Mesh, Object3D, Texture } from 'three/webgpu';
import { LOOK, SUN } from '../config';

/**
 * Instellingen van de render engine (menu: Esc of de knop rechtsboven). Bewaard in localStorage.
 * "Hoog" is de standaard.
 */
export interface GraphicsSettings {
  /** Schaal op de native resolutie (0.5 = halve breedte en hoogte). */
  resolution: number;
  /** Bovengrens voor devicePixelRatio (hoog-DPI-schermen). */
  maxPixelRatio: number;
  /** Renderschaal tijdelijk verlagen als de videokaart de snelheid van het scherm niet haalt (render/frameRate.ts). */
  autoResolution: boolean;

  /** Zonneschaduw van de eigen auto. */
  shadows: boolean;
  /** Resolutie van de schaduwkaart (px). */
  shadowMapSize: number;
  /** Zachtheid van de schaduwrand (straal in pixels van de schaduwkaart). */
  shadowSoftness: number;

  /** Zonneschaduw van het circuit (tunnel, gebouwen, muren, masten). */
  circuitShadows: boolean;

  /** Anti-aliasing: MSAA 4× op de scene-pass. */
  antialias: boolean;
  /** Gloed rond lampen en felle reflecties (één bloom-pass). */
  bloom: boolean;

  /** Anisotrope filtering van alle textures (1 = uit). */
  anisotropy: number;
  /** Belichting overdag en 's nachts (eigen waarde per tijd van de dag). */
  exposure: number;
  exposureNight: number;
  showFps: boolean;
  /** Ideale lijn op de baan (groen gas, geel los, rood remmen). Ook met L. */
  racingLine: boolean;
  /** Ideale lijn alleen rond de bochten (remzone, bocht, uitkomen), niet op de rechte stukken. */
  racingLineCornersOnly: boolean;
  /** Ghost car: je beste ronde rijdt doorzichtig mee. Ook met H. */
  ghost: boolean;
  /** Nacht (sterrenhemel, maanlicht, koplampen). Wisselen laadt de pagina opnieuw. */
  night: boolean;
  /** Fotolucht (HDRI) in plaats van de berekende lucht. */
  hdriSky: boolean;
  /** Auto weerspiegelt de studio-HDRI uit Blender (zoals de Cycles-render) in plaats van de lucht. Alleen overdag. */
  studioReflections: boolean;
  /** Zonnestand (graden): hoogte boven de horizon (alleen berekende lucht) en kompasrichting. */
  sunElevation: number;
  sunAzimuth: number;

  // ---- Stijl (kleur en licht; geen invloed op de snelheid). *Night = eigen waarde voor de nacht. ----
  /** Tone mapping: hoe lineair licht naar schermkleur gaat (three.js-constante: 6 AgX, 4 ACES, 7 Neutral, 2 Reinhard). */
  toneMapping: number;
  /** Contrast rond middengrijs (1 = neutraal). */
  contrast: number;
  contrastNight: number;
  /** Kleurverzadiging (1 = neutraal, 0 = zwart-wit). */
  saturation: number;
  saturationNight: number;
  /** Kleurtemperatuur bovenop de basistoon: −1 koel/blauw … +1 warm/oranje. */
  warmth: number;
  warmthNight: number;
  /** Bloom: sterkte en vanaf welke lineaire helderheid iets gloeit. */
  bloomStrength: number;
  bloomStrengthNight: number;
  bloomThreshold: number;
  bloomThresholdNight: number;
  /** Lichtniveaus (vermenigvuldigers, 1 = standaard): directe zon, omgevingslicht uit de lucht, lichtmasten. */
  sunStrength: number;
  ambient: number;
  ambientNight: number;
  trackLightStrength: number;
  /** Sterkte van de studio-reflecties op de auto (× standaard). */
  carReflections: number;
  /** Luchtperspectief (haze): 0 = uit, 1 = standaard. */
  haze: number;
  hazeNight: number;
  /** Zachte contactschaduw onder de auto (0 = uit, 1 = standaard). */
  contactShadow: number;
}

export type PresetName = 'laag' | 'medium' | 'hoog' | 'ultra';

/** Velden die een preset bepaalt: alleen wat de snelheid bepaalt. Stijl, zon en rijhulp blijven van de speler. */
type PresetValues = Pick<GraphicsSettings, 'resolution' | 'maxPixelRatio' | 'shadows' | 'shadowMapSize' | 'shadowSoftness' | 'circuitShadows' | 'antialias' | 'bloom' | 'anisotropy'>;

export const PRESETS: Record<PresetName, PresetValues> = {
  laag: { resolution: 0.67, maxPixelRatio: 1, shadows: true, shadowMapSize: 1024, shadowSoftness: 2, circuitShadows: false, antialias: false, bloom: false, anisotropy: 4 },
  medium: { resolution: 0.85, maxPixelRatio: 1.5, shadows: true, shadowMapSize: 1024, shadowSoftness: 3, circuitShadows: true, antialias: true, bloom: true, anisotropy: 8 },
  hoog: { resolution: 1, maxPixelRatio: 2, shadows: true, shadowMapSize: 2048, shadowSoftness: 3, circuitShadows: true, antialias: true, bloom: true, anisotropy: 16 },
  ultra: { resolution: 1, maxPixelRatio: 3, shadows: true, shadowMapSize: 4096, shadowSoftness: 4, circuitShadows: true, antialias: true, bloom: true, anisotropy: 16 },
};

/** Telefoon/tablet: lichter standaardbeeld (warmte en accu), zonder FPS-teller. */
const MOBILE = typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;

export const DEFAULT_GRAPHICS: GraphicsSettings = {
  ...(MOBILE ? PRESETS.laag : PRESETS.hoog),
  autoResolution: true,
  exposure: 0.9,
  exposureNight: 1.0,
  showFps: !MOBILE,
  racingLine: true,
  racingLineCornersOnly: false,
  ghost: true,
  // Online (npm run build) start je overdag; lokaal (npm run dev) blijft de nacht de standaard.
  night: !import.meta.env.PROD,
  hdriSky: true,
  studioReflections: true,
  sunElevation: SUN.elevationDeg,
  sunAzimuth: SUN.azimuthDeg,
  toneMapping: 6, // AgX
  contrast: LOOK.day.contrast,
  contrastNight: LOOK.night.contrast,
  saturation: LOOK.day.saturation,
  saturationNight: LOOK.night.saturation,
  warmth: 0.35,
  warmthNight: 0,
  bloomStrength: LOOK.day.bloomStrength,
  bloomStrengthNight: LOOK.night.bloomStrength,
  bloomThreshold: LOOK.day.bloomThreshold,
  bloomThresholdNight: LOOK.night.bloomThreshold,
  sunStrength: 1.05,
  ambient: 1,
  ambientNight: 1,
  trackLightStrength: 1,
  carReflections: 0.5,
  haze: 1.1,
  hazeNight: 1,
  contactShadow: 1.5,
};

const KEY = 'overtake.graphics';
/**
 * Versie van de bewaarde instellingen. Bij een hogere versie worden de velden in RESET_ON_UPGRADE
 * eenmalig teruggezet naar de (nieuwe) standaard; de rest van je instellingen blijft staan.
 */
const VERSION = 3;
const RESET_ON_UPGRADE: Record<number, (keyof GraphicsSettings)[]> = {
  2: ['bloomStrengthNight', 'bloomThresholdNight'], // nachtbloom zachter (2026-12)
  3: ['night'], // online standaard overdag (2026-12)
};

export function loadGraphics(): GraphicsSettings {
  let stored: Record<string, unknown> = {};
  try {
    stored = JSON.parse(localStorage.getItem(KEY) ?? '{}');
  } catch {
    /* negeren */
  }
  const from = typeof stored.version === 'number' ? stored.version : 1;
  for (let v = from + 1; v <= VERSION; v++) for (const k of RESET_ON_UPGRADE[v] ?? []) delete stored[k];
  const out = { ...DEFAULT_GRAPHICS } as Record<string, unknown>;
  for (const [k, def] of Object.entries(DEFAULT_GRAPHICS)) {
    if (typeof stored[k] === typeof def) out[k] = stored[k];
  }
  return out as unknown as GraphicsSettings;
}

export function saveGraphics(s: GraphicsSettings) {
  localStorage.setItem(KEY, JSON.stringify({ ...s, version: VERSION }));
}

/** Welke preset precies overeenkomt met de huidige waarden, of null ("Aangepast"). */
export function matchPreset(s: GraphicsSettings): PresetName | null {
  for (const [name, p] of Object.entries(PRESETS) as [PresetName, PresetValues][]) {
    if ((Object.keys(p) as (keyof PresetValues)[]).every((k) => p[k] === s[k])) return name;
  }
  return null;
}

/**
 * Anisotrope filtering op alle textures in een scene zetten. needsUpdate zorgt dat de GPU-sampler
 * opnieuw wordt aangemaakt.
 */
export function applyAnisotropy(root: Object3D, anisotropy: number) {
  const seen = new Set<Texture>();
  root.traverse((o) => {
    const mesh = o as Mesh;
    if (!mesh.material) return;
    for (const mat of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) {
      for (const v of Object.values(mat)) {
        const t = v as Texture | null;
        if (!t || !(t as { isTexture?: boolean }).isTexture || seen.has(t)) continue;
        seen.add(t);
        if ((t as { isRenderTargetTexture?: boolean }).isRenderTargetTexture || !t.image) continue;
        if (t.anisotropy === anisotropy) continue;
        t.anisotropy = anisotropy;
        t.needsUpdate = true;
      }
    }
  });
}
