/**
 * Motorgeluid-profielen. Eén profiel = één motor; een nieuwe auto krijgt gewoon een eigen profiel.
 *
 * De synthese (engineWorklet.ts) is "physically informed" (naar Baldan, Lachambre, Delle Monache &
 * Boussard, 2015): per cilinder een verbrandingspuls op het juiste krukas-moment, die door een eigen
 * uitlaatspruitstuk-buis (waveguide) naar een verzamelpunt loopt en daarna door de hoofdpijp naar
 * buiten. Karakter komt dus vooral uit: aantal cilinders + ontstekingsvolgorde, buislengtes,
 * reflecties en (turbo-)demping. Alleen platte data — wordt naar de AudioWorklet gestuurd.
 */
export interface EngineSoundProfile {
  id: string;
  name: string;

  /** Ontstekingsmomenten per cilinder in graden binnen één 4-takt cyclus (0..720). */
  firingAngles: number[];
  /** Onder dit toerental klinkt de motor als stationair (fysica stationair is vaak lager). */
  idleRPM: number;
  maxRPM: number;

  pulse: {
    /** Breedte van de uitlaatpuls (blowdown) in krukas-graden. */
    width: number;
    /** Hoeveel turbulentie de puls moduleert (0..1) — "rasp". */
    noise: number;
    /** Bovengrens van die turbulentie (Hz): laag = grommend, hoog = sissend. */
    turbulenceHz: number;
    /** Willekeurige variatie per verbranding (0..1) — maakt het levend i.p.v. synthetisch. */
    jitter: number;
    /** Pulssterkte zonder gas (motorrem) t.o.v. vol gas. */
    offThrottle: number;
  };

  exhaust: {
    /** Lengte van het spruitstuk per cilinder (m); ongelijke lengtes = ruwer karakter. */
    runnerLengths: number[];
    runnerReflection: number; // -1..1
    /** Lengte hoofdpijp (m). */
    pipeLength: number;
    /** Reflectie aan het open einde (negatief = open buis). */
    pipeReflection: number;
    /** Verlies/demping in de buis: 0 = helder, 1 = dof. */
    pipeDamping: number;
    /** Geluidssnelheid in heet uitlaatgas (m/s). */
    gasSpeed: number;
    /** Extra laagdoorlaat door de turbine/demper: 0 = straight pipe, 1 = zeer gedempt. */
    muffling: number;
  };

  intake: { gain: number; freq: number };

  turbo?: {
    /** Tijdconstante om boost op te bouwen / te verliezen (s). */
    spoolTime: number;
    decayTime: number;
    /** Toerental waaronder er (vrijwel) geen boost is. */
    boostRPM: number;
    whistleMinHz: number;
    whistleMaxHz: number;
    whistleGain: number;
    /** Wastegate/compressor-flutter bij gas los met boost. */
    flutterGain: number;
  };

  /** Knallen en ploffen in de uitlaat bij gas los / schakelen (naontsteking). */
  overrun: {
    minRPM: number;
    /** Gemiddeld aantal knallen per seconde direct na gas los. */
    rate: number;
    /** Hoe snel het knallen uitsterft na gas los (s). */
    fade: number;
    gain: number;
  };

  /** Rechte-tand versnellingsbak (jankt met de rijsnelheid). */
  gearWhine: { gain: number; hzPerMs: number };

  /** Verzadiging van de eindtrap — meer = rauwer. */
  drive: number;
  /** Toonfilter op de uitgang (Hz): lager = doffer/verder weg, hoger = helderder. */
  toneHz: number;
  /** Uitgangsniveau. */
  gain: number;
}

/**
 * BMW P48 — DTM Class 1 (2019+): 2,0 l lijn-4 turbo, één turbo, ~455 kW, begrenzer 9500 tpm.
 * Ontstekingsvolgorde 1-3-4-2 (gelijkmatig, elke 180°). Korte 4-in-1 spruitstuk naar de turbo,
 * daarna een korte, vrijwel ongedempte zij-uitlaat: het typische schelle, zoemende DTM-turbogeluid
 * met veel knallen bij het terugschakelen en een duidelijk hoorbare turbo en rechte-tand bak.
 */
export const DTM_P48: EngineSoundProfile = {
  id: 'dtm-p48',
  name: 'BMW P48 2.0 I4 turbo (DTM)',
  firingAngles: [0, 540, 180, 360], // cil. 1, 2, 3, 4 → volgorde 1-3-4-2
  idleRPM: 3000,
  maxRPM: 9500,
  pulse: { width: 150, noise: 0.5, turbulenceHz: 900, jitter: 0.08, offThrottle: 0.18 },
  exhaust: {
    runnerLengths: [0.42, 0.47, 0.45, 0.4],
    runnerReflection: 0.2,
    pipeLength: 1.0,
    pipeReflection: -0.3,
    pipeDamping: 0.6,
    gasSpeed: 620,
    muffling: 0.3,
  },
  intake: { gain: 0.08, freq: 500 },
  turbo: {
    spoolTime: 0.35,
    decayTime: 0.25,
    boostRPM: 3500,
    whistleMinHz: 1800,
    whistleMaxHz: 4200,
    whistleGain: 0.006,
    flutterGain: 0.2,
  },
  overrun: { minRPM: 5000, rate: 9, fade: 1.0, gain: 1.0 },
  gearWhine: { gain: 0.006, hzPerMs: 30 },
  drive: 1.6,
  toneHz: 5000,
  gain: 0.5,
};
