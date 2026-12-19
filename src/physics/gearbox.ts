import { ENGINE, TRANSMISSION } from '../config';

/**
 * Sequentiële versnellingsbak (Hewland DTT-200 stijl) met automatisch schakelen en een
 * launch-koppeling. Jolt draait in ETransmissionMode_Manual; deze klasse bepaalt per physics-step
 * de versnelling en de koppelingswrijving.
 *
 * Waarom niet Jolt's eigen automaat: die houdt de koppeling bij wegrijden volledig dicht, waardoor
 * de motor op stationair toerental in het turbogat blijft hangen. Een echte DTM-auto start met
 * ~6000 tpm en een slippende koppeling.
 *
 * Volgorde R – N – 1 … 6. R, N en 1 kiest de bestuurder altijd zelf (requestShift); daarboven
 * schakelt de automaat op toerental, of de bestuurder in de handmatige modus.
 *
 * Bewust zonder Jolt-/Three-afhankelijkheden (worker-vriendelijk).
 */
export interface GearboxInput {
  /** Gaspedaal 0..1 (de rijrichting bepaalt de gekozen versnelling, niet het pedaal). */
  throttle: number;
  engineRPM: number;
  /** Wielsnelheid omgerekend naar motortoerental in de huidige versnelling (rpm). */
  wheelRPMAtClutch: number;
  /** Snelheid van de auto langs de rijrichting (m/s). */
  speed: number;
  /** Handrem getrokken: koppeling open (motor los van de achterwielen). */
  declutch?: boolean;
}

export interface GearboxOutput {
  gear: number; // -1 = achteruit, 0 = neutraal, 1..n
  clutch: number; // 0..1
  /** Gas dat naar de motor gaat (0..1) — tijdens het schakelen kort onderbroken. */
  throttle: number;
  /** > 0 tijdens een terugschakeling: toerental waar de auto-blip de motor naartoe brengt. */
  blipRPM: number;
}

const LAUNCH = {
  /** Motortoerental waarop de launch-koppeling zich richt. */
  rpm: 4500,
  /** Onder dit toerental is de koppeling volledig open; erboven grijpt hij aan. Gelijk aan stationair,
   *  zodat de auto bij gas meteen vanaf ~3000 tpm wegrijdt (vooruit én achteruit). */
  openRPM: 3000,
};

export class Gearbox {
  gear = 0;
  /** false = handmatig schakelen via requestShift(). */
  automatic = true;
  private shiftRequest = 0; // opgespaarde handmatige schakelverzoeken (+ = op, - = terug)
  private clutch = 0;
  private shiftTimer = 0; // > 0: bezig met schakelen (koppeling open)
  private pendingGear = 0;
  private blipRPM = 0;
  private sinceShift = 1;
  private readonly numGears = TRANSMISSION.gearRatios.length;

  reset() {
    this.gear = 0;
    this.clutch = 0;
    this.shiftTimer = 0;
    this.sinceShift = 1;
    this.shiftRequest = 0;
  }

  /**
   * Op- (+1) of terugschakelen (-1) in de reeks R – N – 1 … 6.
   * Handmatig: altijd. Automaat: alleen tussen R, N en 1 (daarboven schakelt de bak zelf).
   */
  requestShift(dir: 1 | -1) {
    this.shiftRequest = Math.max(-2, Math.min(2, this.shiftRequest + dir));
  }

  update(i: GearboxInput, dt: number): GearboxOutput {
    this.sinceShift += dt;
    const throttle = i.throttle;

    // Bezig met schakelen: koppeling open, gas onderbroken, daarna nieuwe versnelling.
    if (this.shiftTimer > 0) {
      this.shiftTimer -= dt;
      if (this.shiftTimer <= 0) {
        this.gear = this.pendingGear;
        this.sinceShift = 0;
      }
      return { gear: this.gear, clutch: 0, throttle: 0, blipRPM: this.shiftTimer > 0 ? this.blipRPM : 0 };
    }

    // Schakelverzoeken (één per keer). Volgorde: R(-1) – N(0) – 1 … numGears.
    if (this.shiftRequest !== 0) {
      const dir = Math.sign(this.shiftRequest);
      this.shiftRequest -= dir;
      const to = this.gear + dir;
      if (this.canShiftTo(to, i)) this.beginShift(to, i);
    } else if (this.gear === 0 && this.automatic && throttle > 0.1 && i.speed > -1) {
      // Automaat in neutraal: gas geven = in de 1e (achteruit blijft een bewuste keuze met Q).
      this.beginShift(1, i);
    } else if (this.gear > 0 && this.automatic) {
      // Automatisch op- en terugschakelen
      if (i.engineRPM > TRANSMISSION.shiftUpRPM && this.gear < this.numGears && throttle > 0.05 && this.sinceShift > 0.15) {
        this.beginShift(this.gear + 1, i);
      } else if (
        i.engineRPM < TRANSMISSION.shiftDownRPM &&
        this.gear > 1 &&
        this.sinceShift > TRANSMISSION.switchLatency &&
        // niet terugschakelen als de motor daardoor boven de begrenzer zou komen
        (i.wheelRPMAtClutch * TRANSMISSION.gearRatios[this.gear - 2]) / TRANSMISSION.gearRatios[this.gear - 1] < TRANSMISSION.shiftUpRPM - 300
      ) {
        this.beginShift(this.gear - 1, i);
      }
    }
    if (this.shiftTimer > 0) return { gear: this.gear, clutch: 0, throttle: 0, blipRPM: this.blipRPM };

    // Koppeling
    //  - neutraal: open
    //  - geen gas: dicht (motorrem; toeren volgen de wielen, ook bij remmen en terugschakelen),
    //    behalve vlak voor stilstand: dan open zodat de motor niet afslaat maar stationair draait
    //  - gas bij wegrijden (1e/R onder launch-toerental, of elke versnelling onder stationair):
    //    slippende koppeling
    let target = 1;
    const wheelRPM = Math.abs(i.wheelRPMAtClutch);
    const launching =
      this.gear !== 0 && throttle >= 0.02 && ((Math.abs(this.gear) === 1 && wheelRPM < LAUNCH.rpm) || wheelRPM < ENGINE.idleRPM);
    if (this.gear === 0 || i.declutch) target = 0;
    else if (throttle < 0.02) target = wheelRPM < ENGINE.idleRPM * 0.85 ? 0 : 1;
    else if (launching) {
      // Slippende koppeling: grijpt steeds meer aan naarmate de motor richting launch-toerental gaat.
      const open = LAUNCH.openRPM;
      target = Math.min(1, Math.max(0, (i.engineRPM - open) / (LAUNCH.rpm - open)));
    }
    // Koppeling vloeiend laten aangrijpen na een schakeling
    const rate = 1 / Math.max(0.01, TRANSMISSION.clutchReleaseTime);
    this.clutch = target < this.clutch ? target : Math.min(target, this.clutch + rate * dt);
    if (launching && !i.declutch) this.clutch = target;

    // Begrenzer: kapt het gas (handmatig, in neutraal en in de hoogste versnelling).
    const limited = i.engineRPM >= ENGINE.maxRPM - 40;
    return { gear: this.gear, clutch: this.clutch, throttle: limited ? 0 : throttle, blipRPM: 0 };
  }

  /** Mag de bak nu naar versnelling `to`? (vergrendelingen zoals op een echte sequentiële bak) */
  private canShiftTo(to: number, i: GearboxInput) {
    if (to < -1 || to > this.numGears) return false;
    // Automaat: alleen R/N/1 zelf kiezen; in 2+ beslist de bak.
    if (this.automatic && (to > 1 || this.gear > 1)) return false;
    // Achteruit alleen (bijna) stilstaand; 1e niet terwijl je nog achteruit rolt.
    if (to === -1) return i.speed < 1;
    if (to === 1 && this.gear === 0) return i.speed > -1;
    // Overtoerenbeveiliging bij terugschakelen tussen vooruitversnellingen
    if (to >= 1 && to < this.gear) {
      const rpmAfter = (i.wheelRPMAtClutch * TRANSMISSION.gearRatios[to - 1]) / TRANSMISSION.gearRatios[this.gear - 1];
      return rpmAfter < ENGINE.maxRPM;
    }
    return true;
  }

  private beginShift(to: number, i: GearboxInput) {
    // Auto-blip bij terugschakelen (zoals op de echte DTM-bak): motor tijdens de schakeling naar het
    // toerental van de lagere versnelling brengen, zodat de koppeling zonder schok aangrijpt en de
    // achterwielen niet worden afgeremd.
    this.blipRPM = 0;
    if (to >= 1 && to < this.gear) {
      const rpm = (Math.abs(i.wheelRPMAtClutch) * TRANSMISSION.gearRatios[to - 1]) / TRANSMISSION.gearRatios[this.gear - 1];
      this.blipRPM = Math.min(ENGINE.maxRPM - 100, Math.max(ENGINE.idleRPM, rpm));
    }
    this.pendingGear = to;
    this.shiftTimer = TRANSMISSION.switchTime;
    this.clutch = 0;
  }
}
