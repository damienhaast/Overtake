import { BackSide, Mesh, MeshBasicNodeMaterial, SphereGeometry, type Node } from 'three/webgpu';
import { Fn, dot, exp, float, floor, fract, fwidth, length, max, mix, normalize, positionLocal, pow, sin, smoothstep, step, vec3 } from 'three/tsl';
import { NIGHT } from '../config';

type V3 = Node<'vec3'>;

/** Pseudo-willekeurig getal 0..1 per cel (klassieke sin-hash). */
const hash = (p: V3) => fract(sin(dot(p, vec3(127.1, 311.7, 74.7))).mul(43758.5453));

/**
 * Zelfgemaakte nachtlucht (geen foto): een donkerblauwe koepel die naar de horizon iets lichter en
 * warmer wordt (strooilicht van de stad), met sterren die in de shader worden gegenereerd.
 *
 * Sterren: de kijkrichting wordt in een 3D-raster gelegd; een klein deel van de cellen krijgt één ster
 * op een willekeurige plek in die cel, met een willekeurige felheid (veel zwakke, een paar felle).
 * Bij de horizon vervagen ze (dikkere luchtlaag).
 *
 * `withStars = false` geeft alleen het kleurverloop: voor de omgevingskaart (reflecties en
 * omgevingslicht), waar sterren alleen ruis zouden geven.
 */
export function createNightSky(withStars = true) {
  const S = NIGHT.sky;
  const color = Fn(() => {
    const d = normalize(positionLocal);
    const up = max(d.y, 0);

    // Kleurverloop: zenit → horizon, plus de warme gloed vlak boven de horizon.
    const gradient = mix(vec3(...S.horizon), vec3(...S.zenith), pow(up, 0.45));
    const glow = vec3(...S.glowColor).mul(exp(up.mul(-S.glowFalloff)));
    let c = gradient.add(glow);

    if (withStars) {
      const p = d.mul(S.starGrid);
      const cell = floor(p);
      const pick = hash(cell);
      const pos = vec3(hash(cell.add(1.37)), hash(cell.add(7.13)), hash(cell.add(3.71))).mul(0.6).add(0.2);
      const dist = length(fract(p).sub(pos));
      // Minstens ~1 pixel groot (fwidth = cel-afstand per pixel), anders vallen verre sterren weg.
      const px = length(fwidth(p)).mul(0.6);
      const radius = max(float(S.starSize), px.mul(0.9));
      const core = smoothstep(radius.add(px), radius.sub(px).max(0), dist);
      // Felheid: hash^6 → de meeste sterren zwak, een handvol fel.
      const mag = pow(hash(cell.add(11.9)), 6).mul(S.starBright).add(S.starMin);
      // Iets warmer of koeler wit per ster.
      const tint = mix(vec3(1.0, 0.86, 0.72), vec3(0.78, 0.86, 1.0), hash(cell.add(5.3)));
      const horizonFade = smoothstep(0.02, 0.25, d.y);
      const star = core.mul(step(float(1 - S.starDensity), pick)).mul(mag).mul(horizonFade);
      c = c.add(tint.mul(star));
    }
    // Onder de horizon: donkere grond (meestal bedekt door de grasvlakte).
    return mix(vec3(...S.below), c, smoothstep(-0.02, 0.0, d.y));
  })();

  const mat = new MeshBasicNodeMaterial({ side: BackSide, depthWrite: false });
  mat.colorNode = color;
  mat.fog = false;
  const mesh = new Mesh(new SphereGeometry(1, 64, 32), mat);
  mesh.name = withStars ? 'nightSky' : 'nightSkyEnv';
  // Binnen het zichtbereik van de camera (far 2000 m) en van de PMREM-camera (far 100 m) blijven;
  // de koepel volgt de camera, dus de afstand maakt voor het beeld niet uit.
  mesh.scale.setScalar(withStars ? 1500 : 50);
  mesh.frustumCulled = false;
  if (withStars) {
    mesh.onBeforeRender = (_r, _s, camera) => {
      mesh.position.setFromMatrixPosition(camera.matrixWorld);
      mesh.updateMatrixWorld();
    };
  }
  mesh.renderOrder = -1;
  return {
    mesh,
    dispose() {
      mesh.geometry.dispose();
      mat.dispose();
    },
  };
}
