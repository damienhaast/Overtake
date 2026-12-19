/**
 * Centrale configuratie. Alle afmetingen in meters, massa in kg, koppel in Nm.
 *
 * Assenstelsel (gelijk aan het auto-model, dus geen correctie nodig):
 *   +Y = omhoog, +Z = voorkant auto, +X = linkerkant auto (rechterkant = -X).
 * Jolt gebruikt in de vehicle constraint hetzelfde stelsel (mUp = +Y, mForward = +Z).
 */

export const ASSETS = {
  /** Hele auto uit Blender (collectie Auto): carrosserie plus de subcollectie Interior. */
  car: '/models/Car.gltf',
  wheel: '/models/Wheel.gltf',
};

// ---------------------------------------------------------------------------------------------
// Circuits. Wisselen met de cijfertoetsen (1, 2…). De GLB's staan op ware grootte (meters) en
// worden bij het laden gecentreerd. Twee soorten (zie track/track.ts):
//  - vlak: effen donker wegdek op de grijze grondplaat, start uit het begin van de mesh;
//  - 3D: hoogte, texturen, curbs, uitloop en talud uit Blender (yas_build.py / yas_textures.py in
//    het .blend-bestand), met een botsvorm; start/finish uit `overtake_path` in de extras.
// ---------------------------------------------------------------------------------------------
export interface CircuitDef {
  id: string;
  name: string;
  url: string;
  /**
   * Begin van sector 2 en 3: afstand (m) langs de middenlijn vanaf start/finish. Zonder = in drieën
   * op afstand.
   */
  sectors?: [number, number];
}
export const CIRCUITS: CircuitDef[] = [
  {
    id: 'yas-marina',
    name: 'Yas Marina',
    url: '/models/circuits/yas-marina.gltf',
    // Baan 5266 m. S1: start, T1–T4 en de haarspeld (T5) tot op het lange rechte stuk erna.
    // S2: de twee lange rechte stukken met de chicane (T6–T7) en T8–T9, tot vlak voor het
    // hotelgedeelte. S3: het bochtige hotelgedeelte (T10–T16) tot de finish.
    sectors: [1650, 3950],
  },
];

/**
 * Ideale lijn (track/racingLine.ts, rekenwerk in track/racingLineSolver.ts): 3D-pijlen op het asfalt.
 * Groen = gas, geel = gas los / vasthouden door de bocht, rood = remmen. Aan/uit met L of in het menu.
 * De lijn: eerst zo min mogelijk kromming, daarna geoptimaliseerd op rondetijd (late apex in de
 * langzame bochten, eerder recht op het gas). Snelheden uit een model van de auto dicht bij de limiet.
 */
export const RACING_LINE = {
  /** Afstand van het midden van de auto tot de asfaltrand (m). Auto ~2 m breed: bij 0,8 staat het
   *  buitenwiel op apex en uitkomen net op de witte lijn / curb, zoals een coureur. */
  edgeMargin: 0.8,
  /** Hoe zwaar de krapste bocht telt bij het zoeken van de beginlijn (macht van de puntafstand). */
  curvatureWeight: 8,
  /** Extra gewicht op de scherpste plekken (zie solveLine): bochten worden ruimer, apex dichterbij. */
  curvaturePower: 2,
  /**
   * Bandgrip die de lijn gebruikt (µ bij statische last). Gemeten bochtvermogen (skidpad) is
   * ~1,57 (1,65 g op 60 km/u, 2,4 g op 200 met downforce); de lijn zit daar iets onder, zodat een
   * mens het kan volgen. Remmen tot de grip of het remkoppel (zie BRAKES), wat het eerst op is.
   * Ijking (dec 2026): rondetijd van het profiel ~1:45-1:47 op Yas Marina, rijders rijden 1:45-1:50.
   */
  gripCorner: 1.52,
  gripBrake: 1.7,
  /** Grip daalt met de last: µ·(1 − s·downforce/gewicht); s past bij de skidpad-metingen. */
  loadSensitivity: 0.065,
  /** Grootste versnelling bij gas (m/s², tractie achteras) en vermogen aan de wielen (W). */
  maxAccel: 8.5,
  power: 400_000,
  /**
   * Optimalisatie (in een Web Worker, uitkomst per circuit bewaard in localStorage), in vier stappen:
   *  1. coarse: hele bochten dwars verschuiven op rondetijd (grote, zachte bulten)
   *  2. apex: in elke bocht krapper dan maxRadius tot target m van de binnenrand (als dat ≤ maxLoss s kost)
   *  3. fine: fijn bijschaven op rondetijd, met straf op knikken
   *  4. apex nog een keer (de fijne stap kan er net vanaf schuiven)
   * deltas = stapgroottes (m), step = om de hoeveel punten een stuurpunt, bump = breedte (± stuurpunten),
   * smoothness = straf op knikken t.o.v. de lijn vóór die stap. Ijking Yas Marina: profiel 1:44,0, alle
   * apexen binnen 0,2 m.
   */
  optimize: {
    coarse: { deltas: [2, 1], step: 10, bump: 4, smoothness: 0.5 },
    apex: { maxRadius: 90, target: 0.15, spans: [15, 25, 35, 50, 70], maxLoss: 0.12 },
    fine: { deltas: [1, 0.5, 0.25], step: 6, bump: 2, smoothness: 3 },
  },
  /** Hoogte van de pijlen boven het wegdek (m, tegen z-fighting). */
  lift: 0.03,
  /** 3D-pijlen (chevrons): om de hoeveel punten (~2 m per punt), maat en dikte (m), en hoeveel ze
   *  met de punt omhoog staan (graden; achterkant op het asfalt): zo zie je ze ook op snelheid. */
  chevron: { every: 3, width: 1.6, length: 1.45, arm: 0.55, thickness: 0.27, tiltDeg: 25 },
  /**
   * Zichtbaar stuk vóór de auto (m): pijlen verschijnen vanaf `near` (in `fadeIn` m opkomend) en
   * vervagen naar `far` (laatste `fadeOut` m). Kleur: rood als je huidige snelheid meer dan
   * `tolerance` m/s boven de doelsnelheid bij die pijl ligt; geel binnen `slack` m/s eronder.
   * Op snelheid kijk je verder vooruit: minstens `lookAhead` seconden (rempunten vanaf 280 km/u).
   * `brakeLead` (s): rood begint zoveel eerder, voor het opbouwen van de remdruk (reactie + pedaal).
   */
  view: { near: 4, fadeIn: 10, far: 130, fadeOut: 60, opacity: 0.7, tolerance: 2, slack: 6, lookAhead: 3.5, brakeLead: 0.12 },
  /** Alleen-bochten: zoveel meter vóór de remzone en na de bocht (uitkomen) blijven de pijlen zichtbaar. */
  cornerZone: { before: 30, after: 50 },
  colors: { throttle: 0x1fd15a, coast: 0xffc21a, brake: 0xff2a2a },
};

export const STAGE = {
  /** Wegdek en grondplaat (effen kleuren, geen texturen). */
  roadColor: 0x26282c,
  groundColor: 0x8c8f94,
  /** Halve grootte van de grondplaat (m); ook de physics-vloer. */
  groundHalfSize: 4000,
  /** 3D-circuits: geen zichtbare grondplaat, alleen deze onzichtbare vangvloer (m, onder het circuit). */
  catchFloorY: -50,
  friction: 1.0,
};

/**
 * Zon en lucht (Preetham-luchtmodel). Hoogte en richting zijn ook in het menu in te stellen.
 * Standaard: heldere middag, zon op 40° hoogte en 105° kompasrichting (de gekozen dagstijl;
 * schaduw goed zichtbaar vanuit de achtervolgcamera). Helderheid afgestemd op de lucht: zonbeschenen
 * grijze grond is ongeveer zo licht als de lucht bij de horizon, de schaduw krijgt blauw luchtlicht.
 */
/**
 * Nacht: zelfgemaakte sterrenhemel (render/nightSky.ts), geen foto en geen maan. De auto krijgt licht
 * van de lichtmast en zijn koplampen; de lucht geeft alleen een zwak blauw omgevingslicht.
 */
export const NIGHT = {
  sky: {
    /** Lineaire kleuren (belichting 1). */
    zenith: [0.0035, 0.0045, 0.0085] as const,
    horizon: [0.012, 0.0135, 0.018] as const,
    /** Warme gloed vlak boven de horizon (stadslicht) en hoe snel die naar boven toe wegvalt. */
    glowColor: [0.012, 0.008, 0.005] as const,
    glowFalloff: 14,
    below: [0.002, 0.002, 0.0025] as const,
    /** Sterren: rasterdichtheid (hoger = kleinere, meer sterren), deel van de cellen met een ster, grootte in de cel. */
    starGrid: 180,
    starDensity: 0.16,
    starSize: 0.06,
    /** Felheid: zwakste en extra voor de felste (boven ~0,7 gaan ze 's nachts licht gloeien). */
    starMin: 0.25,
    starBright: 3,
  },
  /** Zacht licht onder daken (tunnel), keer `ambient`: daar komt geen lichtmast bij. Lineair RGB. */
  tunnelLight: [0.034, 0.03, 0.024] as [number, number, number],
  /** Omgevingslicht uit de nachtlucht (scene.environmentIntensity): houdt de auto net leesbaar. */
  ambient: 4.5,
};

/**
 * Circuitverlichting 's nachts (render/trackLights.ts): de lichtmasten uit het circuit-model (LAMPS)
 * met lampkoppen (EMISSION) van ~15 m² op ~24 m hoogte, ~37° schuin naar de baan. Neutraal wit (~5000 K,
 * niet blauwig). Er branden steeds `lightCount` echte lampen: op de koppen het dichtst bij de auto.
 */
export const TRACK_LIGHTS = {
  color: 0xfff3e4,
  /** Lichtsterkte per volle lampkop langs de as (candela); opzij meer, zie profile. */
  intensity: 1450,
  /**
   * Lichtverdeling van de schijnwerper (IES): tot beamAngle (graden van de as) neemt de sterkte toe
   * als 1/cos³ (egaal veld op de grond, tot maxGain × de sterkte op de as), daarna valt hij in beamFade
   * graden zacht weg.
   */
  profile: { beamAngle: 58, beamFade: 22, maxGain: 4.5 },
  /** Bereik van het licht (m). */
  range: 250,
  /** Aantal lampen tegelijk (op de dichtstbijzijnde koppen) en het uitfaden naar de rand van het bereik. */
  lightCount: 12,
  fadeStart: 160,
  fadeEnd: 240,
  /** Helderheid van de lampkoppen zelf (emissie). Laag gehouden: anders veel bloom/gloed eromheen. */
  bulbBrightness: 8,
  /** Lichtvlakken binnen deze afstand (m) horen bij één kop; kleinere koppen dan dit (m²) geven geen licht. */
  headMergeDistance: 6,
  minHeadArea: 5,
  /**
   * Het licht staat zoveel meter vóór het midden van de lampkop (langs de bundel).
   */
  lightOffset: 2.5,
  /**
   * Schaduw (render/lampShadows.ts). area: gebied per lampkop op de grond (m, vooruit in de richting van
   * de bundel en erachter). De auto werpt schaduw onder de carCount felste lampen; wisselt er een, dan
   * vervaagt de schaduw in fadeTime seconden. carRadius: straal (m) van het vakje rond de auto;
   * carReach: zo ver (m) van de auto wordt zijn schaduw gezocht.
   */
  shadow: { area: { ahead: 125, behind: 40 }, carCount: 4, carRadius: 3.2, carReach: 11, fadeTime: 0.5 },
};

/**
 * Beeldkarakter per tijd van de dag (render/postfx.ts, render/stage.ts). Overdag en 's nachts gedraagt
 * het oog (en een camera) zich anders, dus elk heeft eigen waarden.
 *  - haze: luchtperspectief. Verre dingen lossen op in de kleur van de horizon (overdag) of in het
 *    donker (nacht). density = uitdoving per meter; max = hoeveel er maximaal "mist" wordt (de
 *    achtergrondlucht zelf krijgt geen mist). heightFalloff: hoger boven de grond = ijlere lucht (per m).
 *  - saturation / tint: kleurcorrectie vóór de tone mapping. 's Nachts ziet het oog minder kleur en
 *    blauwer (Purkinje-effect).
 *  - bloomStrength / bloomThreshold: sterkte van de gloed en vanaf welke (lineaire) helderheid iets
 *    gloeit. Overdag een hoge drempel (anders gloeit de lucht); 's nachts gloeien lampen meer.
 * Contrast, verzadiging en bloom zijn de standaardwaarden van de stijl-instellingen in het menu.
 */
export const LOOK = {
  day: {
    haze: { density: 0.00018, max: 0.55, heightFalloff: 0.004 },
    /** Hazekleur bij de berekende lucht (bij de fotolucht komt die uit de horizon van de foto). */
    hazeColorFallback: [0.55, 0.66, 0.82] as const,
    saturation: 1.0,
    tint: [1.0, 0.995, 0.98] as const,
    /** Contrast rond middengrijs (1 = niets). */
    contrast: 1.0,
    bloomStrength: 0.3,
    bloomThreshold: 3,
  },
  night: {
    haze: { density: 0.00045, max: 0.85, heightFalloff: 0.01 },
    hazeColor: [0.007, 0.0075, 0.009] as const,
    saturation: 0.95,
    tint: [1.0, 1.0, 1.0] as const,
    contrast: 1.14,
    // 's Nachts minder gloed: alleen de felste lampen (lampkoppen, remlicht) bloomen, en zachter.
    bloomStrength: 0.2,
    bloomThreshold: 1.2,
  },
};

export const SUN = {
  /** Fotolucht (HDRI, Poly Haven, CC0). null = alleen de berekende lucht. */
  hdri: '/hdri/kloofendal_48d_partly_cloudy_puresky_4k.hdr' as string | null,
  /**
   * Studio-HDRI uit het Blender-bestand (world: studio_small_08, sterkte 1, AgX, belichting 0). De auto
   * weerspiegelt deze in plaats van de lucht, zodat lak, carbon en metaal er net zo uitzien als in de
   * Cycles-render. rotationY: Blender (Z-op) en three.js (Y-op) leggen de equirect-naad 180° anders.
   */
  studio: { hdri: '/hdri/studio_small_08_2k.hdr', intensity: 0.4, rotationY: Math.PI },
  /**
   * Omgevingslicht uit de fotolucht t.o.v. de zon. De zonneschijf in de foto is afgekapt (gemeten
   * zon:lucht 2,2:1 op een vlak dak, een heldere dag is eerder 5–8:1), waardoor de schaduwkant bijna even
   * licht werd als de zonkant. 0,45 geeft ~5:1. Alleen het licht; de lucht in beeld blijft even helder.
   * (studio.intensity 0,4 houdt de studio-reflecties op de auto in dezelfde verhouding.)
   */
  hdriSkyFill: 0.45,
  /** Albedo van de grond in de omgevingskaart (mix van donker asfalt en de grijze vlakte). */
  hdriGroundAlbedo: 0.15,
  elevationDeg: 40,
  /** Kompasrichting waar de zon staat (graden; 0 = −Z in de wereld, 90 = +X). */
  azimuthDeg: 105,
  /** Directe zon (three.js-eenheden bij belichting 1, AgX). Lager bij lage zon (atmosfeer). */
  intensity: 7.5,
  /** Sterkte van het omgevingslicht uit de lucht (scene.environmentIntensity). */
  skyLight: 0.6,
  /** Hoeveel zonlicht de grond terugkaatst in de omgevingskaart (licht in de schaduw van onderen). */
  bounce: 0.12,
  turbidity: 2.2,
  rayleigh: 1.2,
  mieCoefficient: 0.004,
  mieDirectionalG: 0.85,
  /** Bewolking (0 = strak blauw). */
  cloudCoverage: 0.15,
};

// ---------------------------------------------------------------------------------------------
// Wielposities & -maten, afgeleid uit het auto-model:
//   - remschijven (EXT_Brakes) voor: x ≈ ±0.865, y ≈ 0.336, z ≈ +1.379
//                           achter: x ≈ ±0.865, y ≈ 0.361, z ≈ -1.384
//   - wielkasten: voor boogstraal ≈ 0.38 m, achter ≈ 0.40 m → achterband is groter (DTM:
//     voor 300/680-18, achter 320/710-18)
// De oorsprong van Wheel.glb ligt op de eigen remschijf/naaf; die zetten we op het vlak van de
// remschijf van de body (HUB_X). Het wiel wordt uniform geschaald naar de gewenste bandstraal.
// Het wielhart in rust ligt op y = bandstraal (band raakt de grond op y = 0).
// ---------------------------------------------------------------------------------------------
export const WHEEL_FRONT_Z = 1.379;
export const WHEEL_REAR_Z = -1.384;
/** Afstand van het naafvlak (oorsprong van Wheel.glb) tot het midden van de auto. */
export const WHEEL_HUB_X_FRONT = 0.862;
export const WHEEL_HUB_X_REAR = 0.862;
/** Gewenste bandstraal; Wheel.glb (r = 0.345 m) wordt hierop geschaald. */
export const WHEEL_RADIUS_FRONT = 0.336;
export const WHEEL_RADIUS_REAR = 0.361;

// ---------------------------------------------------------------------------------------------
// Collision shape: compound van boxen die op de carrosserie passen (model-space, min/max).
// De onderkant ligt bewust iets boven de bodem van het model zodat de auto niet over de grond
// schraapt bij inveren.
// ---------------------------------------------------------------------------------------------
export interface CollisionBox { min: [number, number, number]; max: [number, number, number] }
// De overhang vóór en achter de wielen ligt hoger dan het middenstuk: met één platte bak tot in de
// bumpers bleven de scherpe randen op curbs en hellingovergangen hangen (een echte splitter loopt
// schuin op en buigt mee).
export const COLLISION_BOXES: CollisionBox[] = [
  // onderbak tussen de assen
  { min: [-0.96, 0.14, -1.75], max: [0.96, 0.78, 1.75] },
  // overhang voor / achter
  { min: [-0.96, 0.22, 1.75], max: [0.96, 0.78, 2.22] },
  { min: [-0.96, 0.22, -2.6], max: [0.96, 0.78, -1.75] },
  // cabine
  { min: [-0.74, 0.78, -1.55], max: [0.74, 1.16, 0.75] },
];

// ---------------------------------------------------------------------------------------------
// BMW M4 Turbo DTM (2019, "Class 1"). Bronnen: Wikipedia "BMW M4 DTM" en "2019 Deutsche
// Tourenwagen Masters":
//   - BMW P48: 2.0 L 4-in-lijn, één Garrett-turbo, ~610 pk (455 kW), 650 Nm, begrensd op 9500 tpm
//     (+30 pk push-to-pass, nog niet geïmplementeerd)
//   - Hewland DTT-200 6-traps sequentieel, sperdifferentieel, achterwielaandrijving
//   - minimumgewicht 1070 kg incl. rijder en brandstof; wielbasis 2750 mm, breedte 1950 mm
//   - AP Racing carbon remschijven, Hankook Ventus slicks (voor 300/680-18, achter 320/710-18)
// Waarden die niet gepubliceerd zijn (aero, vering, banden) zijn realistische schattingen voor
// een DTM-auto van deze generatie; die staan hieronder als zodanig gemarkeerd.
// ---------------------------------------------------------------------------------------------

// ---------------------------------------------------------------------------------------------
// Massa & zwaartepunt
// ---------------------------------------------------------------------------------------------
export const VEHICLE_MASS = 1070; // kg, reglementair minimum incl. rijder + brandstof
/** Zwaartepunt in model-space: zeer laag (carbon monocoque, motor ver naar achteren) en ~49% op
 *  de vooras. Schatting. */
export const CENTER_OF_MASS: [number, number, number] = [0, 0.36, -0.03];

// ---------------------------------------------------------------------------------------------
// Vering: dubbele draagarmen met pushrods (H&R-veren, ZF Sachs-dempers). Raceauto's met veel
// downforce hebben stijve vering (~3 Hz) en weinig veerweg. Schatting.
// ---------------------------------------------------------------------------------------------
export const SUSPENSION = {
  frequencyFront: 3.2, // Hz
  frequencyRear: 3.0, // Hz
  damping: 0.65, // dempingsratio (1 = kritisch); race-dempers zitten rond 0.6-0.7
  /** Bumpstop per as (m). In het model zit de band in rust ~31 mm (voor) en ~8 mm (achter) onder de
   *  wielkast; meer inveren liet het wiel door de carrosserie komen. De bumpstop ligt nu ~2 mm
   *  vóór de wielkast (achter met de 2 cm extra rijhoogte hieronder): ~29 / ~26 mm inveerweg. */
  minLengthFront: 0.068,
  minLengthRear: 0.067,
  maxLength: 0.12, // m — volledig uitgeveerd
  /** Statische inzakking per as (gemeten in de sim); bepaalt waar het ophangpunt ligt zodat het
   *  wiel in rust precies op de gemodelleerde plek in de wielkast staat. */
  restCompressionFront: 0.023,
  restCompressionRear: 0.027,
  /** Achterkant zoveel hoger (m): het achterwiel staat dan iets lager in de wielkast en heeft
   *  ruimte om in te veren. */
  rideRaiseRear: 0.02,
  /** Jolt's stabilisatorstang werkt veel harder dan de N/m doet vermoeden: met 45000/20000 kwam
   *  het binnenwiel in snelle bochten (≈1,5 g) op 0 N te staan terwijl de vering amper bewoog →
   *  plots gripverlies. Met 8000/5000 houdt elk wiel ≥ 1000 N en neemt de vooras nog ~2/3 van de
   *  gewichtsoverdracht (gemeten in T1 van Yas Marina). */
  antiRollFront: 8000, // N/m
  antiRollRear: 5000, // N/m — zachter dan voor: achteras houdt meer grip → stabiel bij gas en remmen
};

// ---------------------------------------------------------------------------------------------
// Banden (Jolt friction curves). Longitudinaal: x = slip ratio, lateraal: x = slip angle (graden)
// Hankook Ventus slicks: hoge piek-grip, smalle piek. Later te vervangen door een Pacejka-model
// (zie physics/tires.ts).
// ---------------------------------------------------------------------------------------------
export const TIRES = {
  /** Piek-wrijvingscoëfficiënt voorband (slicks ~1.5-1.9, straatbanden ~1.0-1.1). Gekozen op het
   *  gemeten bochtvermogen (skidpad-test, ideale stuurhoek): ~1,65 g op 60 km/u, ~1,9 g op 120,
   *  ~2,4 g op 200: duidelijk boven GT3 (~1,6-2,0 g), zoals een Class 1-auto. */
  grip: 1.8,
  longPeakSlip: 0.09,
  longFalloff: 0.88, // fractie van de piek bij grote slip
  latPeakAngle: 6.5, // graden
  latFalloff: 0.88,
  /** Achterband (320/710-18, breder en groter dan voor): iets meer grip, en na de piek blijft de
   *  grip vrijwel gelijk. Zo houdt de achterkant stand bij remmen + insturen (gewichtsoverdracht
   *  naar voren ontlast de achteras) en spint de auto niet bij de eerste overschrijding. */
  rearGrip: 1.07,
  /** Gelijk aan voor (was 8°): met de hogere rearGrip is de achterband bij kleine hoeken dan iets
   *  stugger dan de voorband, zodat de auto na een stuurcorrectie vanzelf rechtuit gaat. Met 8° bleef
   *  hij na een korte tik ~1 s doordraaien (gemeten op 150 km/u: 3,5° koersverandering i.p.v. 1,6°). */
  rearLatPeakAngle: 6.5,
  rearLatFalloff: 0.97,
  /** Lastgevoeligheid: µ daalt ~8% bij dubbele wiellast (echte slicks: 5-15%). */
  loadSensitivity: 0.08,
  /** Vorm van het grip-budget bij gecombineerde slip: 2 = cirkel, hoger = rond de piek meer zijgrip. */
  combinedSlipExponent: 4,
  /** Gecombineerde slip (frictiecirkel) vervaagt onder deze snelheden naar losse curves: bij
   *  stilstand zijn de slip-getallen ruis. [volledig uit, volledig aan] in m/s. */
  combinedSlipSpeed: [1.5, 5] as [number, number],
  inertia: 1.1, // kg·m² per wiel (18" race-velg + slick)
  angularDamping: 0.15,
};

// ---------------------------------------------------------------------------------------------
// Aandrijving: BMW P48 turbo (650 Nm, 455 kW, 9500 tpm)
// ---------------------------------------------------------------------------------------------
export const ENGINE = {
  maxTorque: 650, // Nm
  minRPM: 1000, // ondergrens voor Jolt; hoger laat de wielen bij wegrijden altijd doorspinnen
  maxRPM: 9500, // begrenzer (reglement)
  /** Stationair toerental (race-motor met zware nokkenassen draait hoog stationair). */
  idleRPM: 3000,
  inertia: 0.18, // kg·m², lichte 4-cilinder met carbon koppeling
  angularDamping: 0.15,
  /** Vrij optoeren bij open koppeling (neutraal, stilstaan, schakelen), in tpm per seconde.
   *  Gekozen zodat stationair → begrenzer ~0,8 s duurt en gas los → stationair ~0,9 s. */
  freeRev: {
    /** Versnelling bij vol gas op het koppelplateau. */
    accel: 18000,
    /** Wrijving/pompverliezen: vast deel + deel dat met het toerental meegroeit (bij max-toeren). */
    frictionBase: 3000,
    frictionAtMax: 7000,
    /** Hoe hard de stationairregeling terugduwt onder stationair (1/s). */
    idleGain: 12,
  },
  /** Genormaliseerde koppelcurve: [rpm / maxRPM, koppel / maxTorque].
   *  Turbo: weinig koppel onderin, 650 Nm-plateau tot ~6700 tpm, daarna constant vermogen
   *  (~455 kW, brandstofdebiet-begrensd) dus dalend koppel. */
  torqueCurve: [
    [0.0, 0.3],
    [0.21, 0.45], // 2000 tpm
    [0.32, 0.62], // 3000
    [0.42, 0.85], // 4000
    [0.5, 1.0], // 4800 — 650 Nm
    [0.7, 1.0], // 6700 — 650 Nm ≈ 455 kW
    [0.79, 0.89], // 7500
    [0.89, 0.79], // 8500
    [0.97, 0.72], // 9200
    [1.0, 0.66], // 9500
  ] as [number, number][],
};

/** Hewland DTT-200, 6 versnellingen sequentieel (schatting). De 1e loopt tot ~110 km/u; de 6e is
 *  zo lang dat de auto op luchtweerstand uitloopt (~289 km/u, ~8800 tpm) en niet op de begrenzer:
 *  dan levert DRS echt topsnelheid op (gemeten ~297 km/u). */
export const TRANSMISSION = {
  gearRatios: [3.93, 3.22, 2.63, 2.05, 1.66, 1.32],
  reverseRatios: [-3.5],
  switchTime: 0.05, // sequentieel met paddles: zeer snel schakelen
  clutchReleaseTime: 0.08,
  switchLatency: 0.3,
  shiftUpRPM: 9200,
  shiftDownRPM: 6200,
  clutchStrength: 15,
};

export const DIFFERENTIAL = {
  /** 'rwd' | 'fwd' | 'awd' */
  drive: 'rwd' as 'rwd' | 'fwd' | 'awd',
  finalDrive: 3.0,
  /** Lager = strakker sperdifferentieel. */
  limitedSlipRatio: 1.3,
};

/** AP Racing carbon schijven, 6-zuiger klauwen. Remverdeling ~68% voor (rem-kracht aan de band):
 *  bij hard remmen gaat veel gewicht naar voren, dus de achteras moet minder remmen om niet te
 *  blokkeren of de achterkant los te remmen tijdens het insturen. */
export const BRAKES = {
  // Max ~2,7 g bij topsnelheid (met downforce), ~1,8 g bij lage snelheid (grip).
  frontTorque: 3060, // Nm per wiel
  rearTorque: 1530, // Nm per wiel
  handbrakeTorque: 3000, // Nm per achterwiel
  /** Handrem trekt de koppeling in (zoals een bestuurder doet), anders wint de motor het van de
   *  handrem en blokkeren de achterwielen niet. */
  handbrakeDeclutch: true,
  /**
   * Rolweerstand (band + lagers + aandrijflijn) als klein, altijd werkend remkoppel per wiel:
   * coëfficiënt × wiellast × straal. Stilstaand houdt dat de auto vast op hellingen tot ~1,8%,
   * rijdend kost het ~190 N (zoals een echte auto). Zonder dit rolde hij al weg op 0,2%.
   */
  rollingResistance: 0.018,
};

export const REVERSE = {
  /** Gas-schaal in de achteruit en maximale achteruitsnelheid. */
  throttleScale: 0.5,
  maxSpeedKmh: 50,
};

/** Rijhulpen. De echte M4 DTM heeft geen TC of ABS; met toetsenbord (alles-of-niets gas en rem)
 *  zijn ze wel prettig. Aan/uit met B en T. */
export const DRIVER_AIDS = {
  tractionControl: true,
  tcTargetSlip: 0.06, // toegestane slip ratio: net onder de bandpiek, zodat er zijgrip overblijft
  tcGain: 2.5,
  /** TC kijkt ook naar wegglijden: slip angle van de aangedreven wielen boven deze factor × de
   *  piekhoek kost gas (zoals motorsport-TC met slip-angle-map). 0 = uit. */
  tcSlipAngleFactor: 1.0,
  tcSlipAngleGain: 1.5,
  abs: true,
  /** Per wiel: remdruk omlaag zodra de slip boven deze ratio komt (net voorbij de bandpiek). */
  absTargetSlip: 0.07,
  absGain: 12,
  /** Tijdconstanten van de ABS-klep (s): druk snel af, langzamer weer op → ~10-15 Hz pulseren. */
  absReleaseTime: 0.01,
  absApplyTime: 0.04,
  /** Onder deze snelheid (m/s) schakelt ABS uit, zoals bij een echte auto (~7 km/h). */
  absMinSpeed: 2,
  /** Vaste slipmarge voor ABS (m/s), klein: ABS moet rond de bandpiek werken. */
  absSlipAllowance: 0.2,
  /** Vaste slipmarge bovenop de ratio (m/s), zodat wegrijden niet wordt gesmoord. Loopt af tot
   *  0 bij slipAllowanceFadeSpeed: op snelheid telt alleen de ratio (doorspinnen kost zijgrip). */
  slipAllowance: 2.5,
  slipAllowanceFadeSpeed: 15, // m/s
  /** Ondergrens van de referentiesnelheid voor de slipberekening (m/s). */
  minRefSpeed: 4,
};

export const STEERING = {
  maxSteerAngle: 0.42, // rad (~24°): racestuurinrichting met kleine uitslag
  /**
   * Maximale stuuruitslag op snelheid (graden): base + speedTerm / v² (v in m/s), nooit meer dan
   * maxSteerAngle. Zoals de benodigde hoek in het echt: bochtstraal-deel (wielbasis·a/v²) plus
   * het verschil in slip angle tussen voor- en achterband. Gemeten optimum (meeste zijgrip, skidpad):
   * ~10,8° op 60 km/u, 6° op 90, 4,8° op 120, ~4,2° op 160-200. Vol insturen (toetsenbord) zit zo
   * net op de grip-piek van de voorband in plaats van ver erover (onderstuur).
   */
  // ≈ 11° op 60 km/u, 7° op 90, 5,6° op 120, 4,8° op 160, 4,4° op 200 (net boven het optimum)
  limitBase: 3.8,
  limitSpeedTerm: 2000,
  /** Stuurwiel volgt de input met een maximale draaisnelheid (fractie van de volle uitslag per
   *  seconde): 7 = midden → vol in ~0,14 s, van links naar rechts in ~0,3 s. Scherp, maar geen
   *  sprong zoals een joystick die je in één keer omgooit. */
  maxRate: 7,
  /** Terug naar het midden mag sneller (zoals een stuur dat zichzelf terugzet): vol → 0 in ~0,07 s. */
  returnRate: 14,
  /** Daarbovenop een korte afvlakking (s), zodat het insturen niet hoekig aanvoelt. */
  smoothing: 0.015,
};

/** DRS (Drag Reduction System): de achtervleugel klapt plat → minder luchtweerstand en minder
 *  downforce achter. Aan/uit met X (controller: A / kruisje); gaat vanzelf dicht bij remmen, zoals in
 *  de DTM. Gemeten: topsnelheid ~289 → ~297 km/u. */
export const DRS = {
  /** Draaihoek van de vleugel om de DRS-empty uit Blender (graden; negatief = voorrand omhoog, platter). */
  openAngleDeg: -14,
  /** Tijd om helemaal open of dicht te gaan (s). */
  moveTime: 0.2,
  /** Minder luchtweerstand (fractie van CdA) en minder downforce op de achteras, volledig open. */
  dragReduction: 0.1,
  rearDownforceReduction: 0.35,
};

/** Aerodynamica (schatting): grote achtervleugel + splitter + diffuser.
 *  ~1000 kg downforce bij 250 km/u (≈ het eigen gewicht), topsnelheid ~290 km/u. */
export const AERO = {
  /** Cd·A (m²): luchtweerstand F = ½·ρ·CdA·v² */
  dragArea: 1.2,
  /** Cl·A (m²): downforce F = ½·ρ·ClA·v² */
  downforceArea: 3.3,
  /** Deel van de downforce dat op de vooras aangrijpt (aero-balans). */
  frontBalance: 0.45, // iets meer achter: stabiel op hoge snelheid (grote achtervleugel)
  airDensity: 1.225,
};

// ---------------------------------------------------------------------------------------------
// Simulatie
// ---------------------------------------------------------------------------------------------
export const PHYSICS_HZ = 240;
export const MAX_SUBSTEPS_PER_FRAME = 24;

// ---------------------------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------------------------
export const RENDER = {
  /** Bovengrens voor devicePixelRatio (telefoons zitten op 2–3: native resolutie). */
  maxPixelRatio: 2,
};

/**
 * Online rijden (net/multiplayer.ts, server/ = de lobbyserver op Cloudflare). url: WebSocket-adres van
 * de server. Online uit `VITE_MP_URL` bij het bouwen (bv. wss://overtake-lobby.<naam>.workers.dev);
 * lokaal de wrangler-dev-server. null = geen online-knop.
 */
export const MULTIPLAYER = {
  url: (import.meta.env.VITE_MP_URL as string | undefined) ?? (import.meta.env.DEV ? 'ws://localhost:8787' : null),
  /** Spelers per lobby: een volle grid (zie server/src/index.ts, MAX_PLAYERS). */
  maxPlayers: 20,
  /** Autostanden per seconde naar de anderen (server laat er max. 40 door). */
  sendRate: 30,
  /** Zo lang (s) niets van een speler gehoord: auto verbergen. */
  timeout: 3,
  /** Naamlabels tot deze afstand (m). */
  labelRange: 250,
};
