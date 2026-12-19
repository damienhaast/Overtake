import { ENGINE } from '../config';

/** Genormaliseerd koppel (0..1) uit de koppelcurve bij een toerental. */
function normalizedTorque(rpm: number) {
  const x = rpm / ENGINE.maxRPM;
  const c = ENGINE.torqueCurve;
  if (x <= c[0][0]) return c[0][1];
  for (let k = 1; k < c.length; k++) {
    if (x <= c[k][0]) {
      const [x0, y0] = c[k - 1], [x1, y1] = c[k];
      return y0 + ((y1 - y0) * (x - x0)) / (x1 - x0);
    }
  }
  return c[c.length - 1][1];
}

/**
 * Motortoerental bij open koppeling (neutraal, stilstaan, tijdens het schakelen).
 * Jolt laat de motor dan te snel optoeren en houdt het toerental vrijwel vast na gas los; dit model
 * geeft een motor met traagheid, wrijving/pompverliezen en een stationairregeling.
 * Geeft het nieuwe toerental terug.
 */
export function freeRevStep(rpm: number, throttle: number, dt: number) {
  const f = ENGINE.freeRev;
  const idle = ENGINE.idleRPM;
  // Wrijving neemt toe met het toerental en vloeit vlak boven stationair weg, zodat de
  // stationairregeling niet tegen de wrijving in hoeft te werken.
  const fade = Math.min(1, Math.max(0, (rpm - idle) / 500));
  const friction = (f.frictionBase + f.frictionAtMax * (rpm / ENGINE.maxRPM)) * fade;
  let acc = throttle * f.accel * normalizedTorque(rpm) - friction;
  if (rpm < idle) acc += (idle - rpm) * f.idleGain;
  return Math.min(ENGINE.maxRPM, Math.max(ENGINE.minRPM, rpm + acc * dt));
}
