import { AERO, BRAKES, RACING_LINE, TIRES, VEHICLE_MASS, WHEEL_RADIUS_FRONT, WHEEL_RADIUS_REAR } from '../config';
import { optimizeLine, solveLine, touchApexes, type CarModel, type P3 } from './racingLineSolver';

/** Model van de auto voor het snelheidsprofiel van de ideale lijn (uit config.ts). */
export function lineCarModel(): CarModel {
  return {
    mass: VEHICLE_MASS,
    downforce: 0.5 * AERO.airDensity * AERO.downforceArea,
    drag: 0.5 * AERO.airDensity * AERO.dragArea,
    gripCorner: RACING_LINE.gripCorner,
    gripBrake: RACING_LINE.gripBrake,
    loadSensitivity: RACING_LINE.loadSensitivity,
    // remkoppel aan de wielen → kracht: zo hard kunnen de remmen zelf (blokkeren daarboven niet meer)
    brakeLimit: ((2 * BRAKES.frontTorque) / WHEEL_RADIUS_FRONT + (2 * BRAKES.rearTorque) / WHEEL_RADIUS_REAR) / VEHICLE_MASS,
    maxAccel: RACING_LINE.maxAccel,
    power: RACING_LINE.power,
    combinedExponent: TIRES.combinedSlipExponent,
    vTop: 80,
  };
}

export function baseLine(center: P3[], widths: number[]) {
  return solveLine(center, widths, {
    edgeMargin: RACING_LINE.edgeMargin,
    curvatureWeight: RACING_LINE.curvatureWeight,
    curvaturePower: RACING_LINE.curvaturePower,
  });
}

/** Lijn op rondetijd met de apex geraakt (seconden werk: in een Web Worker draaien). */
export function optimizedOffsets(center: P3[], widths: number[]) {
  const line = baseLine(center, widths);
  const model = lineCarModel();
  const { coarse, apex, fine } = RACING_LINE.optimize;
  let off = optimizeLine(center, line, model, coarse);
  off = touchApexes(center, line, off, model, apex);
  off = optimizeLine(center, { ...line, off }, model, fine);
  return touchApexes(center, line, off, model, apex);
}

/** Sleutel voor de bewaarde uitkomst: verandert met de baan en met alle instellingen van de lijn. */
export function lineCacheKey(center: P3[], widths: number[]) {
  let h = 2166136261;
  const mix = (x: number) => {
    h ^= Math.round(x * 100);
    h = Math.imul(h, 16777619);
  };
  for (const p of center) { mix(p.x); mix(p.y); mix(p.z); }
  for (const w of widths) mix(w);
  const settings = JSON.stringify([RACING_LINE.edgeMargin, RACING_LINE.curvatureWeight, RACING_LINE.curvaturePower, RACING_LINE.optimize, lineCarModel()]);
  for (let i = 0; i < settings.length; i++) mix(settings.charCodeAt(i));
  return `overtake.line.${center.length}.${(h >>> 0).toString(36)}`;
}
