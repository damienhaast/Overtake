import type { Scene } from 'three/webgpu';
import { cameraPosition, exp, fog, max, positionWorld, uniform, vec3 } from 'three/tsl';

export interface HazeParams {
  /** Uitdoving per meter op grondhoogte. */
  density: number;
  /** Maximale dekking (0..1): ook heel ver weg blijft er iets van het object over. */
  max: number;
  /** Hoe snel de lucht ijler wordt met de hoogte (per meter). */
  heightFalloff: number;
}

/**
 * Luchtperspectief: hoe verder iets weg is, hoe meer het oplost in de kleur van de lucht bij de
 * horizon (overdag) of in het donker ('s nachts). Goedkoop (één exp per pixel), maar het geeft het
 * beeld veel diepte: zonder dit lijken tribunes op 1 km even scherp en verzadigd als de curb voor je.
 *
 * De dichtheid neemt af met de hoogte (exponentiële atmosfeer); voor een straal van camera naar punt
 * wordt de gemiddelde dichtheid langs de straal analytisch uitgerekend. De achtergrondlucht doet niet mee
 * (fog = false op de luchtmaterialen; scene.background krijgt nooit mist).
 *
 * Alles staat in uniforms: dag/nacht of zonnestand wisselen bouwt geen shaders opnieuw.
 */
export function createHaze(scene: Scene) {
  const color = uniform(vec3(0, 0, 0));
  const density = uniform(0);
  const maxAmount = uniform(0);
  const falloff = uniform(0.004);
  /** Instelling (menu): 0 = geen haze, 1 = standaard. */
  const scale = uniform(1);

  const toPoint = positionWorld.sub(cameraPosition);
  const dist = toPoint.length();
  // Gemiddelde van exp(-k·y) tussen camerahoogte en punthoogte (y ≥ 0 = grondniveau van het circuit).
  const y0 = max(cameraPosition.y, 0);
  const dy = toPoint.y;
  const k = falloff;
  const kdy = k.mul(dy);
  const avgDensity = exp(k.mul(y0).negate()).mul(
    kdy.abs().greaterThan(1e-4).select(exp(kdy.negate()).oneMinus().div(kdy), 1),
  );
  const amount = exp(density.mul(scale).mul(avgDensity).mul(dist).negate()).oneMinus().mul(maxAmount);

  scene.fogNode = fog(color, amount);

  return {
    set(p: HazeParams, rgb: readonly [number, number, number]) {
      density.value = p.density;
      maxAmount.value = p.max;
      falloff.value = Math.max(1e-5, p.heightFalloff);
      color.value.set(rgb[0], rgb[1], rgb[2]);
    },
    setScale(s: number) {
      scale.value = s;
    },
    dispose() {
      scene.fogNode = null;
    },
  };
}
