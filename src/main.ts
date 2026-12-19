import { PMREMGenerator, Quaternion, Timer, Vector3, type DataTexture, type Mesh, type Texture } from 'three/webgpu';
import { HDRLoader } from 'three/addons/loaders/HDRLoader.js';
import { createRenderContext } from './render/renderer';
import { createRoofMap } from './render/roofMap';
import { createStage } from './render/stage';
import { loadHdri } from './render/hdri';
import { loadCircuit } from './track/track';
import { warmUp } from './render/warmUp';
import { createRacingLine } from './track/racingLine';
import { loadCarVisual } from './render/carModel';
import { createContactShadow } from './render/contactShadow';
import { createCarLights } from './render/carLights';
import { createTrackLights } from './render/trackLights';
import { createPostFx, type PostFxLook, type PostFxStructure } from './render/postfx';
import { PhysicsWorld } from './physics/world';
import { VehiclePhysics, type VehicleState } from './physics/vehicle';
import { Car } from './vehicle/car';
import { GhostCar, GhostRecorder, STRIDE, loadGhost, saveGhost, type GhostLap } from './vehicle/ghost';
import { Multiplayer, cleanLobbyCode } from './net/multiplayer';
import { RemoteCars } from './net/remoteCars';
import { RemoteBodies } from './physics/remoteBodies';
import { RaceControl } from './net/raceControl';
import { TrackProgress } from './track/progress';
import { setupApp } from './ui/install';
import { HomeScreen } from './ui/homeScreen';
import { InputManager } from './input/input';
import { Haptics, VIBRATION_LEVELS } from './input/haptics';
import { TouchControls } from './ui/touchControls';
import { CameraRig } from './camera/cameraRig';
import { FreeCam } from './camera/freeCam';
import { EngineAudio } from './audio/engineAudio';
import { DTM_P48 } from './audio/engineProfiles';
import { Hud } from './ui/hud';
import { LapHud } from './ui/lapHud';
import { LapTimer } from './track/lapTimer';
import { FpsCounter } from './ui/fpsCounter';
import { FrameRateKeeper } from './render/frameRate';
import { RefreshRate } from './render/refreshRate';
import { SettingsMenu } from './ui/settingsMenu';
import { applyAnisotropy, loadGraphics, saveGraphics, type GraphicsSettings } from './render/graphicsSettings';
import { loading } from './ui/loading';
import { ASSETS, BRAKES, CIRCUITS, DRIVER_AIDS, LOOK, MAX_SUBSTEPS_PER_FRAME, MULTIPLAYER, STAGE, SUN, TIRES } from './config';

/** Gekozen circuit: ?circuit=<id> in de URL, anders het laatst gekozen circuit, anders het eerste. */
const CIRCUIT_KEY = 'overtake.circuit';
function pickCircuit() {
  const id = new URLSearchParams(location.search).get('circuit') ?? localStorage.getItem(CIRCUIT_KEY);
  return CIRCUITS.find((c) => c.id === id) ?? CIRCUITS[0];
}
/** Wisselen = de pagina opnieuw laden met het andere circuit (schone physics en GPU-geheugen). */
function switchCircuit(id: string, autostart = false) {
  localStorage.setItem(CIRCUIT_KEY, id);
  const url = new URL(location.href);
  url.searchParams.set('circuit', id);
  if (autostart) setAutostart();
  location.replace(url);
}

/**
 * Opnieuw laden vanuit het spel (dag/nacht, circuit): daarna meteen weer rijden, zonder
 * homescherm (en in dezelfde lobby: die staat in de adresbalk).
 */
const AUTOSTART_KEY = 'overtake.autostart';
function setAutostart() {
  try {
    sessionStorage.setItem(AUTOSTART_KEY, '1');
  } catch {
    /* dan maar via het homescherm */
  }
}
function takeAutostart() {
  try {
    const on = sessionStorage.getItem(AUTOSTART_KEY) === '1';
    sessionStorage.removeItem(AUTOSTART_KEY);
    return on;
  } catch {
    return false;
  }
}
function reloadIntoGame() {
  setAutostart();
  location.reload();
}

/**
 * Overtake: de auto op een vlak testcircuit (layout testen).
 * Besturing: W/S/A/D of pijltjes, E/Q schakelen, G automaat/handmatig, B ABS, T tractiecontrole,
 * X DRS … — het volledige overzicht (toetsenbord en controller) staat in CONTROLS in input/input.ts
 * en in het menu (Esc).
 */
/** Meet vanaf het laden van de pagina, als er nog niets te tekenen is. */
const refreshRate = new RefreshRate();

async function main() {
  setupApp();
  const app = document.getElementById('app')!;
  const def = pickCircuit();
  const graphics = loadGraphics();
  const haptics = new Haptics();

  // ---- Homescherm vóór het laden: practice of multiplayer, dag of nacht, alle instellingen ----
  // Tot het spel geladen is slaat het menu alleen op; daarna past applyLive alles direct toe.
  let applyLive: (() => void) | null = null;
  let loaded = false;
  /** Na het laden: moet de pagina opnieuw laden voor wat er in het homescherm/menu is veranderd? */
  let needsReload = () => false;
  const menu = new SettingsMenu(app, graphics, () => {
    saveGraphics(graphics);
    home.syncSettings();
    applyLive?.();
  }, {
    circuits: CIRCUITS,
    current: def.id,
    onCircuit: (id) => switchCircuit(id, loaded),
    vibration: { levels: VIBRATION_LEVELS, get: () => haptics.strength, set: (v) => haptics.setStrength(v) },
  });
  const net = MULTIPLAYER.url ? new Multiplayer(MULTIPLAYER.url, def.id) : null;
  let start!: () => void;
  const started = new Promise<void>((resolve) => (start = resolve));
  const home = new HomeScreen(app, {
    circuitName: def.name,
    net,
    toolbar: menu.toolbar,
    openSettings: () => menu.open(),
    getNight: () => graphics.night,
    setNight: (v) => {
      graphics.night = v;
      saveGraphics(graphics);
      menu.sync();
    },
    pendingNote: () => (loaded && needsReload() ? 'Bij rijden wordt het circuit opnieuw geladen.' : ''),
    onStart: () => {
      if (!loaded) return start();
      if (needsReload()) return reloadIntoGame();
      home.close();
    },
  });
  if (takeAutostart()) {
    // Herladen vanuit het spel: meteen door, in dezelfde lobby als die in de link staat.
    const lobby = cleanLobbyCode(new URLSearchParams(location.search).get('lobby') ?? '');
    if (lobby && net?.name) net.join(lobby);
    start();
  }
  loading.hide();
  await started;
  home.close();
  loading.show('Laden…');

  const { renderer, scene, camera, backend, gpu, setResolution, setAutoScale } = await createRenderContext(app);
  console.info(`[overtake] ${backend} op ${gpu || 'onbekende GPU'}`);

  // Dag of nacht: een andere lucht, die bij het starten wordt geladen (wisselen = opnieuw laden).
  const night = graphics.night;
  needsReload = () => graphics.night !== night;
  const hdriUrl = night ? null : SUN.hdri; // 's nachts een zelfgemaakte sterrenhemel (nightSky.ts)
  const groundAlbedo = SUN.hdriGroundAlbedo;
  loading.set(`Auto en ${def.name} laden…`);
  const [visual, world, circuit, hdri] = await Promise.all([
    loadCarVisual(ASSETS.car, ASSETS.wheel),
    PhysicsWorld.create(),
    loadCircuit(def, STAGE.roadColor),
    hdriUrl
      ? loadHdri(hdriUrl, groundAlbedo).catch((err: unknown) => {
          console.warn('[overtake] HDRI laden mislukt, berekende lucht:', err);
          return null;
        })
      : null,
  ]);

  // ---- Wereld: grondplaat (ook de physics-vloer) met het circuit erop ----
  // Een 3D-circuit heeft zijn eigen botsvorm (wegdek + uitloop): daar geen zichtbare grondplaat,
  // alleen een onzichtbare vangvloer ver onder het circuit.
  const roof = createRoofMap(renderer, circuit.root);
  const stage = createStage(renderer, scene, hdri, circuit.root, roof, night);
  scene.add(circuit.root);
  const groundPlate = scene.getObjectByName('ground');
  if (groundPlate) groundPlate.visible = !circuit.collision;
  world.addGround(STAGE.groundHalfSize, STAGE.friction, circuit.collision ? STAGE.catchFloorY : 0);
  // 3D-circuit (met hoogteverschil): wegdek, uitloop, curbs en talud als statische botsvorm.
  for (const part of circuit.collision ?? []) world.addStaticMesh(part.vertices, part.indices, STAGE.friction);
  const SPAWN = circuit.spawn;
  // Circuitverlichting uit het model (lichtmasten + lampkoppen): 's nachts aan, overdag uit.
  const trackLights = createTrackLights(renderer, scene, circuit.root, visual.root, roof, night);
  // Ideale lijn voor beginners (aan/uit: L of menu → Rijhulp), op het wegdek, curbs en randlijn.
  const lineSurfaces: Mesh[] = [];
  circuit.root.traverse((o) => {
    if ((o as Mesh).isMesh && ['Wegdek', 'Curbs', 'Randlijn'].includes(o.name)) lineSurfaces.push(o as Mesh);
  });
  if (!lineSurfaces.length) circuit.root.traverse((o) => (o as Mesh).isMesh && o.name !== 'startFinish' && lineSurfaces.push(o as Mesh));
  const racingLine = circuit.timing ? createRacingLine(circuit.timing, lineSurfaces) : null;
  if (racingLine) scene.add(racingLine.object);

  // ---- Auto ----
  // Reflecties van de auto: de studio uit Blender (zoals de Cycles-render), of de lucht (scene.environment).
  let studioEnv: Texture | null = null;
  const studioP = night
    ? Promise.resolve(null)
    : (new HDRLoader().loadAsync(SUN.studio.hdri) as Promise<DataTexture>)
        .then((t) => {
          const pm = new PMREMGenerator(renderer);
          studioEnv = pm.fromEquirectangular(t).texture;
          t.dispose();
          pm.dispose();
          return studioEnv;
        })
        .catch((err: unknown) => {
          console.warn('[overtake] studio-HDRI laden mislukt, de auto weerspiegelt de lucht:', err);
          return null;
        });
  let carEnvKey = '';
  const applyCarEnv = (studio: boolean, strength = 1) => {
    const use = studio && !!studioEnv;
    if (String(use) !== carEnvKey) {
      // alleen bij een wissel (needsUpdate = shaders opnieuw)
      carEnvKey = String(use);
      if (use) visual.setEnvMap(studioEnv, SUN.studio.intensity, SUN.studio.rotationY);
      else visual.setEnvMap(null, 1);
    }
    studioIntensity = use ? SUN.studio.intensity * strength : 0;
    if (use) visual.setEnvIntensity(studioIntensity * carSkyLight);
  };
  // De studio-reflecties van de auto kennen de tunnel niet (de lucht wel, zie roofMap.ts): onder een dak
  // zelf dimmen. Per beeld één straal omhoog, om de beurt op vijf plekken rond de auto.
  let carSkyLight = 1;
  let studioIntensity = 0;
  let roofSpot = 0;
  const ROOF_SPOTS = [[0, 0], [2.5, 2.5], [-2.5, 2.5], [2.5, -2.5], [-2.5, -2.5]];
  const updateCarSky = (p: Vector3, dt: number) => {
    if (!studioIntensity) return;
    const [dx, dz] = ROOF_SPOTS[roofSpot++ % ROOF_SPOTS.length];
    const open = world.isCovered(p.x + dx, p.y, p.z + dz) ? 0.12 : 1;
    carSkyLight += (open - carSkyLight) * (1 - Math.exp(-dt * 7));
    visual.setEnvIntensity(studioIntensity * carSkyLight);
  };
  applyCarEnv(false);
  // Ghost: kopie van het automodel (vóór de lampen erbij komen), rijdt je beste ronde.
  const ghost = new GhostCar(visual);
  scene.add(visual.root, ghost.root);
  const carLights = createCarLights(visual, night);
  const contactShadow = createContactShadow(scene, visual.bodyBounds, visual.wheelLayout);
  const physics = new VehiclePhysics(world, visual.wheelLayout, SPAWN.position);
  physics.gearbox.automatic = true;
  const car = new Car(physics, visual);

  const input = new InputManager();
  const rig = new CameraRig(camera, renderer.domElement);
  // Vrije camera (P): het spel staat stil, vliegen met WASD + muis.
  const freeCam = new FreeCam(camera, renderer.domElement, (code) => input.isDown(code));
  // Alleen in de dev-server: handvat voor debuggen/testen vanuit de console.
  if (import.meta.env.DEV) Object.assign(window, { __overtake: { car, physics, world, circuit, camera, rig, freeCam, scene, TIRES, BRAKES, DRIVER_AIDS } });
  const velocity = new Vector3();
  const chaseTarget = { position: car.renderPos, quaternion: car.renderQuat, velocity };
  const wheelContacts = () => car.curr.wheels.map((w) => (w.contact ? w.contactPoint : null));

  const lapTimer = circuit.timing ? new LapTimer(def.id, circuit.timing, def.sectors) : null;
  /** Afstand langs de baan (racestanden, terugzetten na een crash). */
  const track = circuit.timing ? new TrackProgress(circuit.timing.path) : null;
  // Ghost: elke ronde wordt opgenomen; is hij sneller dan de bewaarde ghost, dan wordt hij de nieuwe.
  const recorder = new GhostRecorder();
  /** Online sessies (kwalificatie, race); pas na het laden, zie onder. */
  let race: RaceControl | null = null;
  let ghostLap: GhostLap | null = loadGhost(def.id);
  if (lapTimer) {
    lapTimer.onStart = () => recorder.begin();
    lapTimer.onCancel = () => recorder.cancel();
    lapTimer.onFinish = (time) => {
      race?.onValidLap(time);
      if (ghostLap && time >= ghostLap.time) return;
      const lap = recorder.finish(time);
      if (!lap) return;
      ghostLap = lap;
      saveGhost(def.id, lap);
    };
  }
  if (import.meta.env.DEV) Object.assign(window, { __overtake: { ...(window as unknown as { __overtake: object }).__overtake, lapTimer, ghost, recorder, getGhostLap: () => ghostLap, stage, trackLights, racingLine } });
  const carPos = new Vector3();
  // Wielen in wereld-space voor de track limits: contactpunt met de grond, of (in de lucht) het wielcentrum.
  const wheelPts = [new Vector3(), new Vector3(), new Vector3(), new Vector3()];
  const bodyQuat = new Quaternion();
  const bodyPos = new Vector3();
  const wheelsWorld = (s: VehicleState) => {
    bodyQuat.fromArray(s.quat);
    s.wheels.forEach((w, i) => {
      if (w.contact) wheelPts[i].fromArray(w.contactPoint);
      else wheelPts[i].fromArray(w.pos).applyQuaternion(bodyQuat).add(bodyPos.fromArray(s.pos));
    });
    return wheelPts;
  };
  /**
   * Startvak. Practice: pole. Online: elke speler een eigen vak op de geschilderde grid, op volgorde
   * van binnenkomst in de lobby (laagste id = pole), zodat niemand in een ander start.
   */
  const spawnSlot = (): { position: [number, number, number]; yaw: number } => {
    const grid = circuit.grid;
    if (!grid.length) return SPAWN;
    if (!net?.online) return grid[0];
    const ids = [net.myId, ...[...net.others()].map((p) => p.id)].sort((x, y) => x - y);
    return grid[ids.indexOf(net.myId) % grid.length];
  };
  const placeCar = (slot: { position: [number, number, number]; yaw: number }) => {
    physics.reset(slot.position, slot.yaw);
    car.snap();
    car.render(1);
    rig.snap(chaseTarget);
  };
  const resetCar = () => {
    // In een race: terug op de baan waar je bent (de ronde loopt door), niet naar de grid.
    if (race?.racing && track) {
      const p = track.pointAt(track.locate(-1, car.curr.pos[0], car.curr.pos[2]));
      placeCar({ position: [p.x, p.y + 0.3, p.z], yaw: p.yaw });
      return;
    }
    lapTimer?.reset();
    placeCar(spawnSlot());
  };
  resetCar();
  stage.update(car.renderPos);
  trackLights.update(car.renderPos);
  contactShadow.update(car.renderPos, car.renderQuat, wheelContacts());

  // Browsers starten audio pas na een gebruikersactie (toets of klik/tik).
  const engineAudio = new EngineAudio(DTM_P48);
  const audioUnlock = new AbortController();
  const unlockAudio = () =>
    void engineAudio
      .start()
      .then(() => engineAudio.running && audioUnlock.abort())
      .catch((err: unknown) => console.warn('[overtake] audio starten mislukt:', err));
  unlockAudio();
  for (const type of ['keydown', 'pointerdown'] as const) {
    window.addEventListener(type, unlockAudio, { signal: audioUnlock.signal });
  }

  // Ideale lijn op rondetijd (Web Worker, alleen de eerste keer per baan; daarna bewaard).
  if (racingLine) {
    loading.set('Ideale lijn berekenen…');
    await Promise.race([racingLine.ready, new Promise((r) => setTimeout(r, 15000))]);
  }
  // ---- Grafische instellingen (menu: Esc / knop rechtsboven), live toegepast en bewaard ----
  let anisotropy = 0;
  let sunKey = '';
  const applyGraphics = (g: GraphicsSettings) => {
    // Zon verplaatst: lucht, licht en omgevingskaart opnieuw (de lak krijgt de nieuwe kaart).
    if (`${g.hdriSky}/${g.sunElevation}/${g.sunAzimuth}` !== sunKey) {
      sunKey = `${g.hdriSky}/${g.sunElevation}/${g.sunAzimuth}`;
      stage.setSun(g.sunElevation, g.sunAzimuth, g.hdriSky);
    }
    setResolution(g.resolution, g.maxPixelRatio);
    stage.setCircuitShadow(g.circuitShadows);
    trackLights.setCircuitShadow(g.circuitShadows);
    trackLights.setShadows(g.shadows, g.shadowMapSize, g.shadowSoftness);
    stage.setShadows(g.shadows, g.shadowMapSize, g.shadowSoftness);
    renderer.toneMappingExposure = night ? g.exposureNight : g.exposure;
    renderer.toneMapping = g.toneMapping as typeof renderer.toneMapping;
    if (g.anisotropy !== anisotropy) applyAnisotropy(scene, (anisotropy = g.anisotropy));
    applyCarEnv(g.studioReflections && !night, g.carReflections);
    stage.setLevels(g.sunStrength, night ? g.ambientNight : g.ambient, night ? g.hazeNight : g.haze);
    trackLights.setStrength(g.trackLightStrength);
    contactShadow.setStrength(g.contactShadow);
    postfx?.setLook(lookOf(g));
    if (racingLine) {
      racingLine.object.visible = g.racingLine;
      racingLine.cornersOnly = g.racingLineCornersOnly;
    }
  };
  // Stijl (menu → Stijl): eigen waarden voor dag en nacht. De basistint komt uit LOOK in config.ts;
  // warmte schuift die naar koel of warm.
  const look = night ? LOOK.night : LOOK.day;
  const lookOf = (g: GraphicsSettings): PostFxLook => {
    const warmth = night ? g.warmthNight : g.warmth;
    return {
      contrast: night ? g.contrastNight : g.contrast,
      saturation: night ? g.saturationNight : g.saturation,
      tint: [look.tint[0] * (1 + 0.08 * warmth), look.tint[1] * (1 + 0.01 * warmth), look.tint[2] * (1 - 0.1 * warmth)],
      bloomStrength: night ? g.bloomStrengthNight : g.bloomStrength,
      bloomThreshold: night ? g.bloomThresholdNight : g.bloomThreshold,
    };
  };
  // MSAA en bloom aan/uit zitten in de opbouw van de pipeline: alleen dan opnieuw opbouwen.
  const structureOf = (g: GraphicsSettings): PostFxStructure => ({ antialias: g.antialias, bloom: g.bloom });
  let postfx: ReturnType<typeof createPostFx> | null = null;
  // Eerst de studio-reflecties binnen: die wisselen de shaders van de auto.
  await studioP;
  applyGraphics(graphics);
  postfx = createPostFx(renderer, scene, camera, structureOf(graphics));
  postfx.setLook(lookOf(graphics));
  loading.set('Beeld voorbereiden…');
  await warmUp(renderer, scene, [ghost.root], postfx);
  let postfxKey = JSON.stringify(structureOf(graphics));
  let rebuildTimer = 0;
  const fps = new FpsCounter(app, renderer, { backend, gpu });
  fps.visible = graphics.showFps;
  const frameRate = new FrameRateKeeper(setAutoScale);
  frameRate.enabled = graphics.autoResolution;
  const qualityOf = (g: GraphicsSettings) => [g.autoResolution, g.resolution, g.maxPixelRatio, g.shadows, g.shadowMapSize, g.circuitShadows, g.antialias, g.bloom].join();
  let qualityKey = qualityOf(graphics);
  applyLive = () => {
    if (needsReload()) {
      reloadIntoGame();
      return;
    }
    applyGraphics(graphics);
    if (qualityOf(graphics) !== qualityKey) {
      qualityKey = qualityOf(graphics);
      frameRate.enabled = graphics.autoResolution;
      frameRate.reset();
    }
    fps.visible = graphics.showFps;
    window.clearTimeout(rebuildTimer);
    if (JSON.stringify(structureOf(graphics)) === postfxKey) return;
    rebuildTimer = window.setTimeout(() => {
      postfx?.dispose();
      postfxKey = JSON.stringify(structureOf(graphics));
      postfx = createPostFx(renderer, scene, camera, structureOf(graphics));
      postfx.setLook(lookOf(graphics));
    }, 150);
  };
  const touch = new TouchControls(app, input, () => haptics.enabled);
  const lapHud = lapTimer ? new LapHud(app) : null;
  // Online: andere spelers in de lobby als auto's.
  // Botsbaar: elke andere auto is een kinematische body met dezelfde vorm als de eigen auto.
  const remoteBodies = net ? new RemoteBodies(world, physics.shape) : null;
  const remotes = net ? new RemoteCars(net, visual, scene, app, night, remoteBodies) : null;
  race = net && remotes && lapTimer && track
    ? new RaceControl(app, net, lapTimer, remotes, track, {
        placeOnGrid: (slot) => {
          lapTimer.reset();
          const grid = circuit.grid;
          placeCar(grid.length ? grid[Math.min(slot, grid.length - 1)] : SPAWN);
        },
        myPos: () => car.curr.pos,
      })
    : null;
  home.setInGame();
  loaded = true;
  const netState = new Float32Array(STRIDE);
  let sendTimer = 0;
  /** Eigen stand naar de lobby (ook als het spel stilstaat: dan staat de auto stil). */
  let accumulator = 0;
  const sendNet = (frameDt: number, time: number) => {
    if (!net?.online) return;
    sendTimer += frameDt;
    if (sendTimer < 1 / MULTIPLAYER.sendRate) return;
    sendTimer %= 1 / MULTIPLAYER.sendRate;
    recorder.snapshot(car.curr, physics.drs, netState);
    // De stand hoort bij het laatste physics-moment, iets vóór dit frame.
    net.sendState(netState, input.state.brake, time - accumulator * 1000);
  };
  if (import.meta.env.DEV) Object.assign(window, { __overtake: { ...(window as unknown as { __overtake: object }).__overtake, net, remotes, home, race, circuit, frameRate, refreshRate, renderer, contactShadow, fps, carSky: updateCarSky, drawFrame: () => postfx?.render() } });
  const hud = new Hud(app, physics.maxRPM, `${def.name} · wissel met ${CIRCUITS.map((_, i) => i + 1).join('/')}`);

  // -------------------------------------------------------------------------------------------
  // Game loop: vaste physics-timestep (240 Hz) met accumulator + interpolatie van de visuals.
  // -------------------------------------------------------------------------------------------
  const timer = new Timer();
  timer.connect(document);

  renderer.setAnimationLoop((time) => {
    timer.update(time);
    const rawDt = timer.getDelta();
    const frameDt = Math.min(rawDt, 0.1); // na een tab-switch niet doorspoelen
    const cpuStart = performance.now();
    frameRate.update(time, refreshRate.hz);
    fps.refreshRate = refreshRate.hz;
    fps.update(rawDt);
    // Een canvas van 0×0 (ingeklapt venster) geeft WebGPU-validatiefouten → niet renderen.
    const draw = () => {
      sendNet(rawDt, time);
      remotes?.labels(camera);
      race?.update();
      if (window.innerWidth > 0 && window.innerHeight > 0) postfx?.render();
      fps.endFrame(performance.now() - cpuStart);
    };

    remotes?.update(time);

    // Start / Options op de controller opent en sluit het menu (ook tijdens de pauze).
    if (input.pollMenuButton()) menu.toggle();
    // Instellingenmenu of homescherm open: het spel staat stil, alleen het beeld wordt nog getekend
    // (andere spelers rijden wel door).
    if (menu.isOpen || home.isOpen) {
      haptics.stop();
      touch.releaseAll();
      input.clearPresses();
      engineAudio.update(car.curr.rpm, 0, 0);
      accumulator = 0;
      draw();
      return;
    }

    input.update(frameDt);
    if (input.consumePress('KeyP')) {
      if (freeCam.active) {
        freeCam.exit();
        rig.snap(chaseTarget);
      } else freeCam.enter();
      rig.lookEnabled = !freeCam.active;
    }
    // Vrije camera: het spel staat stil (zoals het menu), alleen de camera vliegt.
    if (freeCam.active) {
      haptics.stop();
      input.clearPresses();
      engineAudio.update(car.curr.rpm, 0, 0);
      accumulator = 0;
      freeCam.update(frameDt);
      draw();
      return;
    }
    if (input.consumePress('KeyF')) {
      graphics.showFps = fps.visible = !fps.visible;
      saveGraphics(graphics);
      menu.sync();
    }
    if (input.consumePress('KeyL')) {
      // overal → alleen in de bochten → uit → overal
      if (!graphics.racingLine) [graphics.racingLine, graphics.racingLineCornersOnly] = [true, false];
      else if (!graphics.racingLineCornersOnly) graphics.racingLineCornersOnly = true;
      else graphics.racingLine = false;
      if (racingLine) {
        racingLine.object.visible = graphics.racingLine;
        racingLine.cornersOnly = graphics.racingLineCornersOnly;
      }
      saveGraphics(graphics);
      menu.sync();
    }
    if (input.consumePress('KeyH')) {
      graphics.ghost = !graphics.ghost;
      saveGraphics(graphics);
      menu.sync();
    }
    if (input.consumePress('KeyG')) physics.gearbox.automatic = !physics.gearbox.automatic;
    if (input.consumePress('KeyB')) DRIVER_AIDS.abs = !DRIVER_AIDS.abs;
    if (input.consumePress('KeyT')) DRIVER_AIDS.tractionControl = !DRIVER_AIDS.tractionControl;
    if (input.consumePress('KeyM')) engineAudio.setMuted(!engineAudio.settings.muted);
    if (input.consumePress('KeyR')) resetCar();
    if (input.consumePress('KeyX')) car.drsOpen = !car.drsOpen;
    CIRCUITS.forEach((c, i) => input.consumePress(`Digit${i + 1}`) && c.id !== def.id && switchCircuit(c.id));
    const shift = input.consumeShift();
    if (shift) physics.gearbox.requestShift(shift);

    const dt = world.fixedDt;
    accumulator += frameDt;
    // Andere spelers: hun botsbody over de steps van dit frame naar hun (getekende) stand bewegen.
    const planned = Math.min(Math.floor(accumulator / dt), MAX_SUBSTEPS_PER_FRAME);
    if (planned > 0) remotes?.stepBodies(planned * dt);
    let steps = 0;
    while (accumulator >= dt && steps < MAX_SUBSTEPS_PER_FRAME) {
      car.applyInput(race?.frozen ? { ...input.state, throttle: 0, brake: 1, handbrake: 0 } : input.state);
      world.step();
      car.capture();
      lapTimer?.step(carPos.fromArray(car.curr.pos), dt, wheelsWorld(car.curr));
      race?.afterStep();
      recorder.step(car.prev, car.curr, lapTimer?.current ?? null, dt);
      recorder.setDrs(physics.drs);
      accumulator -= dt;
      steps++;
    }
    if (steps === MAX_SUBSTEPS_PER_FRAME) accumulator = 0; // spiral-of-death voorkomen

    car.render(accumulator / dt);
    // Ghost op dezelfde rondetijd als de getekende auto (die loopt (1 − alpha) step achter op de physics).
    const lapNow = lapTimer?.current ?? null;
    // Ghost alleen in practice: online rijden er echte auto's.
    if (graphics.ghost && !net?.lobby && lapNow !== null) ghost.show(ghostLap, lapNow - dt + accumulator, car.renderPos);
    else ghost.hide();
    velocity.fromArray(car.curr.vel);
    rig.update(chaseTarget, frameDt, input.look);
    stage.update(car.renderPos);
    trackLights.update(car.renderPos);
    updateCarSky(car.renderPos, frameDt);
    racingLine?.update(car.renderPos, car.curr.forwardSpeed);
    contactShadow.update(car.renderPos, car.renderQuat, wheelContacts());
    carLights.update(input.state.brake);
    engineAudio.update(car.curr.rpm, car.curr.throttle, car.curr.forwardSpeed);
    haptics.update(car.curr, frameDt, { absActive: car.absActive, tcActive: car.tcActive, handbrake: input.state.handbrake, brake: input.state.brake });
    touch.update(input.device, car.drsOpen, physics.gearbox.automatic);
    hud.update({
      speedKmh: car.speedKmh,
      rpm: car.curr.rpm,
      gear: car.curr.gear,
      abs: DRIVER_AIDS.abs,
      absActive: car.absActive,
      tc: DRIVER_AIDS.tractionControl,
      tcActive: car.tcActive,
      drs: car.drsOpen,
      automatic: physics.gearbox.automatic,
    });
    if (lapTimer) lapHud?.update(lapTimer, performance.now() / 1000);

    draw();
  });
  loading.hide();

  // Handmatig opruimen (o.a. bij Vite HMR) — Jolt-geheugen wordt niet door de GC beheerd.
  const dispose = () => {
    renderer.setAnimationLoop(null);
    audioUnlock.abort();
    timer.dispose();
    input.dispose();
    freeCam.dispose();
    rig.dispose();
    engineAudio.dispose();
    haptics.stop();
    hud.dispose();
    lapHud?.dispose();
    home.dispose();
    race?.dispose();
    remotes?.dispose();
    remoteBodies?.dispose();
    net?.dispose();
    postfx?.dispose();
    menu.dispose();
    touch.dispose();
    fps.dispose();
    refreshRate.dispose();
    physics.dispose();
    world.dispose();
    contactShadow.dispose();
    ghost.dispose();
    trackLights.dispose();
    roof.dispose();
    racingLine?.dispose();
    stage.dispose();
    circuit.dispose();
    visual.dispose();
    renderer.dispose();
    renderer.domElement.remove();
  };
  window.addEventListener('pagehide', dispose, { once: true });
  if (import.meta.hot) import.meta.hot.dispose(dispose);
}

main().catch((err: unknown) => {
  console.error('[overtake] starten mislukt:', err);
  loading.fail(`Laden mislukt: ${err instanceof Error ? err.message : String(err)}`);
});
