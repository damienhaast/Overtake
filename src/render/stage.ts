import {
  CircleGeometry,
  Color,
  DirectionalLight,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  PlaneGeometry,
  PMREMGenerator,
  Scene,
  Vector3,
  type Object3D,
  type RenderTarget,
  type Texture,
  type WebGPURenderer,
} from 'three/webgpu';
import { pmremTexture, uniform } from 'three/tsl';
import { SkyMesh } from 'three/addons/objects/SkyMesh.js';
import { LOOK, NIGHT, STAGE, SUN } from '../config';
import type { Hdri } from './hdri';
import { createNightSky } from './nightSky';
import { createHaze } from './haze';
import { SHADOW_LAYER } from './carModel';
import { createCircuitShadow } from './circuitShadow';
import type { RoofMap } from './roofMap';
import { edgeShadowFilter } from './shadowFilter';

/** Halve breedte van de schaduwkaart rond de auto (m): auto ~4,9 × 2,0 m plus marge. */
const SHADOW_HALF = 3.2;
/** Afstand van de (directionele) lichtbron tot de auto. */
const SUN_DISTANCE = 20;

/**
 * Buitenomgeving met twee soorten lucht:
 *  - HDRI (fotolucht): een echte foto als achtergrond en omgevingslicht; de zon
 *    staat precies op de zon in de foto en is even fel (de hele foto draait mee met de
 *    zonrichting; de hoogte ligt vast)
 *  - berekend (Preetham-model): zon op elke hoogte en richting, omgevingslicht uit dezelfde lucht
 * De eigen auto werpt zonneschaduw (op de baan en op zichzelf) en het circuit heeft
 * een vaste schaduwkaart (circuitShadow.ts).
 */
export function createStage(
  renderer: WebGPURenderer,
  scene: Scene,
  hdri: Hdri | null,
  circuitRoot: Object3D,
  roof: RoofMap,
  night = false,
) {
  // ---- Lucht (achtergrond) ----
  const sky = new SkyMesh();
  sky.scale.setScalar(10000);
  sky.frustumCulled = false;
  sky.turbidity.value = SUN.turbidity;
  sky.rayleigh.value = SUN.rayleigh;
  sky.mieCoefficient.value = SUN.mieCoefficient;
  sky.mieDirectionalG.value = SUN.mieDirectionalG;
  sky.cloudCoverage.value = SUN.cloudCoverage;
  sky.material.fog = false;
  scene.add(sky);

  // ---- Luchtperspectief (haze): verre dingen lossen op in de horizon ----
  const haze = createHaze(scene);

  // ---- Grondplaat (gras) ----
  const groundGeo = new PlaneGeometry(STAGE.groundHalfSize * 2, STAGE.groundHalfSize * 2);
  groundGeo.rotateX(-Math.PI / 2);
  const groundMat = new MeshStandardMaterial({ color: STAGE.groundColor, roughness: 0.95, metalness: 0 });
  const ground = new Mesh(groundGeo, groundMat);
  ground.name = 'ground';
  ground.receiveShadow = true;

  // ---- Zon ----
  const sun = new DirectionalLight(0xffffff, SUN.intensity);
  // Schaduwkaart strak om de auto. Een schaduw ligt vanuit de zon gezien precies achter zijn werper,
  // dus dit vierkant vangt bij elke zonnestand de schaduw op de grond én van de auto op zichzelf.
  // 2048 px = ~3 mm per pixel.
  const shadowCam = sun.shadow.camera;
  shadowCam.left = shadowCam.bottom = -SHADOW_HALF;
  shadowCam.right = shadowCam.top = SHADOW_HALF;
  shadowCam.near = SUN_DISTANCE - 6;
  shadowCam.far = SUN_DISTANCE + 60; // tot ver achter de auto: de grond onder een lage zon
  shadowCam.layers.set(SHADOW_LAYER); // alleen de schaduwvorm van de auto
  sun.shadow.bias = -0.00005;
  (sun.shadow as unknown as { filterNode: unknown }).filterNode = edgeShadowFilter;
  // Schaduw van het circuit: als factor op de kleur van de zon, dus voor elk materiaal (ook de auto).
  // Met een eigen colorNode geeft three.js kleur en sterkte niet meer zelf door: zie applyLevels.
  const circuitShadow = night ? null : createCircuitShadow(renderer, scene, circuitRoot);
  const sunColor = uniform(new Color());
  if (circuitShadow) (sun as unknown as { colorNode: unknown }).colorNode = circuitShadow.node.mul(sunColor);
  scene.add(ground, sun, sun.target);

  // ---- Omgevingslicht: de lucht (zonder zonneschijf, die doet het directe licht) boven een
  //      grondschijf die het zonlicht terugkaatst. Opnieuw gebakken als de zon verplaatst. ----
  const envScene = new Scene();
  const envSky = new SkyMesh();
  envSky.scale.setScalar(10000);
  for (const k of ['turbidity', 'rayleigh', 'mieCoefficient', 'mieDirectionalG', 'cloudCoverage'] as const) {
    envSky[k].value = sky[k].value;
  }
  envSky.showSunDisc.value = 0;
  const bounceMat = new MeshBasicMaterial({ color: 0x000000 });
  const bounceGeo = new CircleGeometry(500, 32);
  bounceGeo.rotateX(-Math.PI / 2);
  const bounce = new Mesh(bounceGeo, bounceMat);
  bounce.position.y = -2;
  envScene.add(envSky, bounce);
  const pmrem = new PMREMGenerator(renderer);
  let envRT: RenderTarget | null = null;

  // Omgevingslicht en weerspiegeling van de lucht, per pixel gedempt onder een dak (tunnel).
  let envNode: { value: Texture } | null = null;
  const setEnvironment = (tex: Texture) => {
    scene.environment = tex;
    if (envNode) envNode.value = tex;
    else {
      const node = pmremTexture(tex);
      envNode = node as unknown as { value: Texture };
      (scene as unknown as { environmentNode: unknown }).environmentNode = roof.skyLight(node, uniform(new Color(...(night ? NIGHT.tunnelLight : [0, 0, 0]))));
    }
  };

  const dir = new Vector3();
  const Y = new Vector3(0, 1, 0);
  const ground_ = new Color(STAGE.groundColor);
  let lastCar = new Vector3();

  // Lichtniveaus: basis (uit de lucht/het model) × instelling in het menu.
  let baseSun = SUN.intensity;
  let baseEnv = 1;
  let sunScale = 1;
  let envScale = 1;
  const applyLevels = () => {
    sun.intensity = baseSun * sunScale;
    sunColor.value.copy(sun.color).multiplyScalar(sun.intensity);
    scene.environmentIntensity = baseEnv * envScale;
  };

  // HDRI: omgevingskaart één keer bakken; de rotatie gaat via scene.*Rotation (geen nieuwe bake).
  let hdriEnv: RenderTarget | null = null;
  const hdriSunAz = hdri ? Math.atan2(hdri.sunDir.x, -hdri.sunDir.z) : 0;

  function setHdriSun(azimuthDeg: number) {
    const h = hdri!;
    hdriEnv ??= pmrem.fromEquirectangular(h.environment);
    // Draaien om Y over φ verlaagt de kompasrichting met φ: φ = (zon in de foto) − (gewenst).
    const phi = hdriSunAz - (azimuthDeg * Math.PI) / 180;
    scene.background = h.background;
    setEnvironment(hdriEnv.texture);
    scene.backgroundRotation.set(0, phi, 0);
    scene.environmentRotation.set(0, phi, 0);
    // Belichting gekalibreerd op de zon: zon = SUN.intensity, lucht en achtergrond in dezelfde verhouding als in de foto.
    const k = SUN.intensity / h.sunIrradiance;
    scene.backgroundIntensity = k;
    baseEnv = k * SUN.hdriSkyFill;
    sun.color.setRGB(1, 0.98, 0.95);
    baseSun = SUN.intensity;
    applyLevels();
    dir.copy(h.sunDir).applyAxisAngle(Y, phi);
    circuitShadow?.setSun(dir);
    sky.visible = false;
    // Haze in de kleur van de horizon in de foto, even fel als de achtergrond daar.
    haze.set(LOOK.day.haze, h.horizon.map((c) => c * k) as [number, number, number]);
    update(lastCar);
  }

  // ---- Nacht: eigen sterrenhemel, geen zon/maan. Omgevingslicht uit dezelfde lucht zonder sterren. ----
  const nightSky = night ? createNightSky(true) : null;
  const nightEnvSky = night ? createNightSky(false) : null;
  let nightEnv: RenderTarget | null = null;
  if (nightSky && nightEnvSky) {
    scene.add(nightSky.mesh);
    const envNight = new Scene();
    envNight.add(nightEnvSky.mesh);
    nightEnv = pmrem.fromScene(envNight, 0);
  }

  function setNight() {
    sky.visible = false;
    scene.background = null;
    scene.backgroundIntensity = 1;
    scene.backgroundRotation.set(0, 0, 0);
    setEnvironment(nightEnv!.texture);
    scene.environmentRotation.set(0, 0, 0);
    baseEnv = NIGHT.ambient;
    baseSun = 0;
    applyLevels();
    sun.visible = false;
    haze.set(LOOK.night.haze, LOOK.night.hazeColor);
  }

  function setSun(elevationDeg: number, azimuthDeg: number, useHdri = true) {
    if (night) return setNight();
    if (useHdri && hdri) return setHdriSun(azimuthDeg);
    sky.visible = true;
    scene.background = null;
    scene.backgroundIntensity = 1;
    scene.backgroundRotation.set(0, 0, 0);
    scene.environmentRotation.set(0, 0, 0);
    const el = (elevationDeg * Math.PI) / 180;
    const az = (azimuthDeg * Math.PI) / 180;
    dir.set(Math.sin(az) * Math.cos(el), Math.sin(el), -Math.cos(az) * Math.cos(el));
    circuitShadow?.setSun(dir);
    sky.sunPosition.value.copy(dir);
    envSky.sunPosition.value.copy(dir);

    // Zonlicht door de atmosfeer: lager = minder en warmer (langere weg door de lucht).
    const airMass = 1 / (Math.sin(el) + 0.15 * Math.pow(93.885 - (90 - elevationDeg), -1.253));
    const t = (k: number) => Math.exp(-k * (airMass - 1));
    sun.color.setRGB(1, t(0.045) * 0.985, t(0.12) * 0.95);
    baseSun = SUN.intensity * Math.min(1, Math.max(0, Math.sin(el) * 4)) * t(0.08);

    // Terugkaatsing van de grond: albedo × invallend zonlicht (grof), in de env-map.
    bounceMat.color.copy(ground_).multiply(sun.color).multiplyScalar(baseSun * Math.max(0, Math.sin(el)) * SUN.bounce);

    envRT?.dispose();
    envRT = pmrem.fromScene(envScene, 0);
    setEnvironment(envRT.texture);
    baseEnv = SUN.skyLight;
    applyLevels();
    // Haze: blauwgrijs, ongeveer zo licht als de lucht bij de horizon; lage zon = donkerder en warmer.
    const hz = baseSun * 0.12;
    const [hr, hg, hb] = LOOK.day.hazeColorFallback;
    haze.set(LOOK.day.haze, [hr * hz, hg * hz * sun.color.g, hb * hz * sun.color.b]);
    update(lastCar);
  }

  function update(car: Vector3) {
    lastCar = car;
    sun.target.position.copy(car);
    sun.position.copy(car).addScaledVector(dir, SUN_DISTANCE);
    sun.target.updateMatrixWorld();
  }

  setSun(SUN.elevationDeg, SUN.azimuthDeg, true);

  return {
    setSun,
    /** Schaduw van de auto (instellingenmenu): aan/uit, resolutie van de schaduwkaart, zachtheid. */
    setShadows(enabled: boolean, mapSize: number, softness: number) {
      sun.castShadow = enabled && !night;
      sun.shadow.mapSize.setScalar(mapSize);
      sun.shadow.radius = softness;
      // Van het oppervlak af, naar de pixelgrootte en zachtheid: geen strepen van de auto op zichzelf.
      sun.shadow.normalBias = ((SHADOW_HALF * 2) / mapSize) * (1 + softness * 0.5);
    },
    /** Schaduw van het circuit (instellingenmenu) aan/uit. */
    setCircuitShadow(enabled: boolean) {
      circuitShadow?.setEnabled(enabled);
    },
    /**
     * Lichtniveaus en sfeer (instellingenmenu, vermenigvuldigers; 1 = standaard): directe zon,
     * omgevingslicht uit de lucht en luchtperspectief (haze).
     */
    setLevels(sunStrength: number, ambient: number, hazeAmount: number) {
      sunScale = sunStrength;
      envScale = ambient;
      applyLevels();
      haze.setScale(hazeAmount);
    },
    /** Zon met de auto mee laten schuiven. */
    update,
    dispose() {
      circuitShadow?.dispose();
      haze.dispose();
      envRT?.dispose();
      hdriEnv?.dispose();
      nightEnv?.dispose();
      nightSky?.dispose();
      nightEnvSky?.dispose();
      hdri?.dispose();
      pmrem.dispose();
      sky.geometry.dispose();
      sky.material.dispose();
      envSky.geometry.dispose();
      envSky.material.dispose();
      bounceGeo.dispose();
      bounceMat.dispose();
      groundGeo.dispose();
      groundMat.dispose();
      sun.shadow.dispose();
      sun.dispose();
    },
  };
}
