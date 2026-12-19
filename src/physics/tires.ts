import type { JoltModule } from './world';

/**
 * Bandenmodel.
 *
 * 1. Wrijvingscurves (Jolt LinearCurve): grip als functie van slip ratio (longitudinaal) en
 *    slip angle in graden (lateraal). Dezelfde punten gebruiken we in JS (evalCurve) voor:
 * 2. Gecombineerde slip (frictiecirkel, "similarity"-methode): Jolt rekent langs- en zijgrip los
 *    van elkaar uit, waardoor een geblokkeerd of doorspinnend wiel nog volle zijgrip heeft. In het
 *    echt deelt een band één grip-budget: blokkeer je de achterwielen (handrem) of spin je ze door,
 *    dan breekt de achterkant uit. We normaliseren beide slips op hun piek, nemen de totale slip
 *    s = |(sx, sy)| en verdelen de grip bij s over de richting van de slip.
 * 3. Lastgevoeligheid: een zwaarder belaste band heeft een iets lagere wrijvingscoëfficiënt. Zo
 *    kost gewichtsoverdracht (bochten, remmen) netto grip, zoals bij echte banden.
 */
export interface TireParams {
  grip: number;
  longPeakSlip: number;
  longFalloff: number;
  latPeakAngle: number;
  latFalloff: number;
  /** Achterband: grip-factor t.o.v. de voorband (bredere 320-slick). */
  rearGrip: number;
  /** Achterband: piekhoek en afval na de piek (vlakker = vergevingsgezinder, minder snel spinnen). */
  rearLatPeakAngle: number;
  rearLatFalloff: number;
  /** Afname van µ per eenheid extra belasting t.o.v. de statische wiellast (0 = uit). */
  loadSensitivity: number;
  /** Vorm van het grip-budget bij gecombineerde slip (2 = cirkel, hoger = vergevingsgezinder). */
  combinedSlipExponent: number;
}

export type Axle = 'front' | 'rear';
type Curve = [number, number][];
type LinearCurve = InstanceType<JoltModule['LinearCurve']>;

function longitudinalPoints(p: TireParams, axle: Axle): Curve {
  const grip = p.grip * (axle === 'rear' ? p.rearGrip : 1);
  return [
    [0.0, 0.0],
    [p.longPeakSlip * 0.5, grip * 0.75],
    [p.longPeakSlip, grip],
    [0.25, grip * (p.longFalloff + (1 - p.longFalloff) * 0.35)],
    [1.0, grip * p.longFalloff],
  ];
}

function lateralPoints(p: TireParams, axle: Axle): Curve {
  const rear = axle === 'rear';
  const grip = p.grip * (rear ? p.rearGrip : 1);
  const peak = latPeak(p, axle);
  const falloff = rear ? p.rearLatFalloff : p.latFalloff;
  return [
    [0.0, 0.0],
    [peak * 0.5, grip * 0.78],
    [peak, grip],
    [peak * 2.5, grip * (falloff + (1 - falloff) * 0.3)],
    [90.0, grip * falloff],
  ];
}

const latPeak = (p: TireParams, axle: Axle) => (axle === 'rear' ? p.rearLatPeakAngle : p.latPeakAngle);

function fill(curve: LinearCurve, pts: Curve) {
  curve.Clear();
  for (const [x, y] of pts) curve.AddPoint(x, y);
}

export function fillLongitudinalCurve(curve: LinearCurve, p: TireParams, axle: Axle) {
  fill(curve, longitudinalPoints(p, axle));
}

export function fillLateralCurve(curve: LinearCurve, p: TireParams, axle: Axle) {
  fill(curve, lateralPoints(p, axle));
}

/** Stuksgewijs lineair, buiten het bereik geklemd (zoals Jolt's LinearCurve). */
function evalCurve(c: Curve, x: number) {
  if (x <= c[0][0]) return c[0][1];
  for (let i = 1; i < c.length; i++) {
    if (x <= c[i][0]) {
      const [x0, y0] = c[i - 1];
      const [x1, y1] = c[i];
      return y0 + ((y1 - y0) * (x - x0)) / (x1 - x0);
    }
  }
  return c[c.length - 1][1];
}

/** Voorberekende curves per as, voor de gecombineerde-slip-berekening per physics-step. */
export class CombinedSlipTire {
  private long!: Curve;
  private lat!: Curve;
  private longPeak = 0;
  private latPeakDeg = 0;

  constructor(
    private readonly axle: Axle,
    private params: TireParams,
  ) {
    this.update(params);
  }

  update(p: TireParams) {
    this.params = p;
    this.long = longitudinalPoints(p, this.axle);
    this.lat = lateralPoints(p, this.axle);
    this.longPeak = p.longPeakSlip;
    this.latPeakDeg = latPeak(p, this.axle);
  }

  /**
   * Maximale wrijvingscoëfficiënten (langs, zij) bij deze slips, vóór de ondergrond-factor.
   * @param slipRatio |slip ratio| (0..1+)
   * @param slipAngleDeg |slip angle| in graden (0..90)
   * @param loadRatio wiellast / statische wiellast
   * @param blend 0 = losse curves (Jolt-standaard), 1 = volledig gecombineerd
   */
  friction(slipRatio: number, slipAngleDeg: number, loadRatio: number, blend: number): [number, number] {
    const k = Math.min(1, slipRatio);
    const a = Math.min(90, slipAngleDeg);
    let fx = evalCurve(this.long, k);
    let fy = evalCurve(this.lat, a);

    const sx = k / this.longPeak;
    const sy = a / this.latPeakDeg;
    // Lp-norm: p = 2 is de klassieke frictiecirkel; hoger = "vierkanter": rond de piek blijft meer
    // zijgrip over bij een beetje wielslip, terwijl een geblokkeerd/doorspinnend wiel nog steeds
    // vrijwel alle zijgrip verliest (handrem, burn-out).
    const pExp = this.params.combinedSlipExponent;
    const s = (sx ** pExp + sy ** pExp) ** (1 / pExp);
    if (blend > 0 && s > 1e-4) {
      const cx = evalCurve(this.long, s * this.longPeak) * (sx / s);
      const cy = evalCurve(this.lat, s * this.latPeakDeg) * (sy / s);
      fx += (cx - fx) * blend;
      fy += (cy - fy) * blend;
    }

    const load = 1 - this.params.loadSensitivity * (loadRatio - 1);
    const scale = Math.min(1.15, Math.max(0.75, load));
    return [fx * scale, fy * scale];
  }
}
