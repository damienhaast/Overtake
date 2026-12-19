/* eslint-disable @typescript-eslint/no-explicit-any */
import type { DepthTexture, LightShadow } from 'three/webgpu';
import { Fn, If, add, float, reference, texture, vec2, vec4 } from 'three/tsl';

/**
 * Zachte schaduwrand (PCF, vast raster van 4 × 4 bilineaire vergelijkingen: glad, zonder ruis) die
 * alleen betaalt waar het nodig is:
 *  1. buiten de schaduwkaart (bij de autoschaduw bijna het hele beeld): niets lezen, gewoon licht;
 *  2. erbinnen eerst 5 monsters: de vier hoeken van het raster en het midden. Zijn die het eens
 *     (helemaal licht of helemaal schaduw), dan is de pixel klaar;
 *  3. alleen op de rand van de schaduw de overige 12.
 * p = plek in de kaart (xy 0..1) en diepte; stepUv = afstand tussen de monsters.
 */
export function softShadow(depthTexture: DepthTexture, p: any, stepUv: any, enabled?: any): any {
  const lit: any = float(1).toVar();
  const inside: any = p.x.greaterThan(0).and(p.x.lessThan(1)).and(p.y.greaterThan(0)).and(p.y.lessThan(1)).and(p.z.lessThan(1));
  If(enabled ? inside.and(enabled) : inside, () => {
    const at = (x: number, y: number): any => texture(depthTexture, p.xy.add(stepUv.mul(vec2(x, y)))).compare(p.z);
    const sum = (list: [number, number][]): any => add(...(list.map(([x, y]) => at(x, y)) as [any, any, ...any[]]));
    const O = [-1.5, -0.5, 0.5, 1.5];
    const grid = O.flatMap((y) => O.map((x): [number, number] => [x, y]));
    const isCorner = ([x, y]: [number, number]) => Math.abs(x) === 1.5 && Math.abs(y) === 1.5;

    const corners: any = sum(grid.filter(isCorner)).toVar();
    const probe: any = corners.add(at(0, 0)).toVar();
    lit.assign(probe.mul(1 / 5));
    If(probe.greaterThan(0.001).and(probe.lessThan(4.999)), () => {
      lit.assign(corners.add(sum(grid.filter((g) => !isCorner(g)))).mul(1 / 16));
    });
  });
  return lit;
}

/** Filter voor de schaduwkaart van de auto (shadow.filterNode). */
export const edgeShadowFilter = Fn(({ depthTexture, shadowCoord, shadow }: { depthTexture: DepthTexture; shadowCoord: any; shadow: LightShadow }) => {
  // Als uniform: schaduwresolutie en zachtheid uit het menu werken zonder de shader opnieuw te bouwen.
  const size: any = reference('mapSize', 'vec2', shadow);
  const radius: any = reference('radius', 'float', shadow);
  // Afstand tussen de monsters: de halve straal (minstens een halve texel).
  return softShadow(depthTexture, shadowCoord, vec2(radius.mul(0.5).max(0.5)).div(size).toVar());
});

/**
 * Goedkope zachte schaduw voor veel lampen tegelijk (alleen WebGPU), zonder afgeleiden (anders wordt de
 * shader enorm). soft: 4 × 4 pixels in vier opzoekingen, rand 3 pixels breed; anders 2 × 2 in één
 * opzoeking, rand 1 pixel breed. uv = plek in de kaart, size = pixels van de kaart.
 */
export function gatherShadow(depthTexture: DepthTexture, uv: any, z: any, size: any, soft: boolean): any {
  const at: any = uv.mul(size).sub(0.5).toVar();
  const base: any = at.floor().toVar();
  const f: any = at.sub(base).toVar();
  // Volgorde van gather: linksonder, rechtsonder, rechtsboven, linksboven.
  const block = (dx: any, dy: any, wx: [any, any], wy: [any, any]) =>
    (texture(depthTexture, base.add(vec2(dx, dy)).div(size)) as any).gather().compare(z)
      .dot(vec4(wx[0].mul(wy[1]), wx[1].mul(wy[1]), wx[1].mul(wy[0]), wx[0].mul(wy[0])));
  if (!soft) return block(1, 1, [f.x.oneMinus(), f.x], [f.y.oneMinus(), f.y]);
  const one = float(1);
  const x0: [any, any] = [f.x.oneMinus(), one], x1: [any, any] = [one, f.x];
  const y0: [any, any] = [f.y.oneMinus(), one], y1: [any, any] = [one, f.y];
  return add(block(0, 0, x0, y0), block(2, 0, x1, y0), block(0, 2, x0, y1), block(2, 2, x1, y1)).mul(1 / 9);
}
