import {
  CanvasTexture,
  type Box3,
  Matrix4,
  Vector3,
  Mesh,
  MeshBasicMaterial,
  PlaneGeometry,
  SRGBColorSpace,
  type Quaternion,
  type Scene,

} from 'three/webgpu';
import type { WheelLayout } from '../vehicle/layout';

/**
 * Zachte contactschaduw (ambient occlusion onder de auto). Het omgevingslicht verlicht de grond
 * onder de auto net zo fel als ernaast, waardoor de auto lijkt te zweven; de shadow map vangt alleen
 * het directe licht. Een vlak met een vervaagde donkere vorm lost dat goedkoop op.
 *
 * De vorm volgt de auto: een donkere kern zo groot als de onderkant van de carrosserie (body: maten
 * in model-space), die net buiten de auto zacht wegloopt (anders zit de hele schaduw onder de auto
 * verstopt en zie je van opzij gewoon lichte grond onder de dorpels), plus een donkerder plek onder
 * elke band, waar die de grond raakt.
 */
export function createContactShadow(scene: Scene, body: Box3, wheels: readonly WheelLayout[]) {
  const MARGIN = 0.5; // m vlak rondom de carrosserie voor de zachte rand
  const PX = 48; // pixels per meter
  const minX = body.min.x - MARGIN, maxX = body.max.x + MARGIN;
  const minZ = body.min.z - MARGIN, maxZ = body.max.z + MARGIN;
  const width = maxX - minX, length = maxZ - minZ;
  const W = Math.ceil(width * PX), H = Math.ceil(length * PX);
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d')!;
  // Canvas: links = -x, boven = -z (achterkant), zie de basis in update().
  const cx = (x: number) => (x - minX) * PX;
  const cz = (z: number) => (z - minZ) * PX;
  // Kern: de onderkant van de carrosserie (iets ingekort: neus en achterkant lopen schuin op).
  const inset = 0.12;
  ctx.filter = `blur(${Math.round(0.22 * PX)}px)`;
  ctx.fillStyle = 'rgba(0,0,0,0.85)';
  ctx.beginPath();
  ctx.roundRect(cx(body.min.x + inset), cz(body.min.z + inset * 2), (body.max.x - body.min.x - inset * 2) * PX, (body.max.z - body.min.z - inset * 4) * PX, 0.35 * PX);
  ctx.fill();
  // Banden: kleine, scherpere vlekken waar de band de grond raakt.
  ctx.filter = `blur(${Math.round(0.06 * PX)}px)`;
  ctx.fillStyle = 'rgba(0,0,0,1)';
  for (const w of wheels) {
    ctx.beginPath();
    ctx.ellipse(cx(w.rest[0]), cz(w.rest[2]), (w.width / 2) * PX, w.radius * 0.45 * PX, 0, 0, Math.PI * 2);
    ctx.fill();
  }
  const tex = new CanvasTexture(canvas);
  tex.colorSpace = SRGBColorSpace;

  const mat = new MeshBasicMaterial({
    map: tex,
    transparent: true,
    opacity: 0.75,
    depthWrite: false, // zwarte vorm; de alpha uit de canvas bepaalt de zachtheid
  });
  const geo = new PlaneGeometry(width, length);
  geo.rotateX(-Math.PI / 2);
  geo.translate((minX + maxX) / 2, 0, (minZ + maxZ) / 2);
  const mesh = new Mesh(geo, mat);
  mesh.renderOrder = 1;
  mesh.name = 'contactShadow';
  scene.add(mesh);

  const fwd = new Vector3(), side = new Vector3(), normal = new Vector3(0, 1, 0), a = new Vector3(), b = new Vector3();
  const basis = new Matrix4();
  let groundY = 0;
  let airborne = 0;
  /** Instelling (menu): 0 = uit, 1 = standaard. */
  let strength = 1;

  return {
    mesh,
    setStrength(s: number) {
      strength = s;
      mesh.visible = s > 0;
    },
    /**
     * Volg de auto op het grondvlak onder de wielen (heuvels, hellingen). `contacts` = contactpunt
     * per wiel in wereld-space, of null als dat wiel los van de grond is.
     */
    update(pos: Vector3, quat: Quaternion, contacts: ([number, number, number] | null)[]) {
      const hit = contacts.filter((c): c is [number, number, number] => !!c);
      if (hit.length >= 3) {
        // Vlak door drie wielcontacten; hoogte op dat vlak recht onder de auto.
        const [p0, p1, p2] = hit;
        a.set(p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]);
        b.set(p2[0] - p0[0], p2[1] - p0[1], p2[2] - p0[2]);
        normal.crossVectors(a, b).normalize();
        if (normal.y < 0) normal.negate();
        if (normal.y < 0.3) normal.set(0, 1, 0);
        const cx = hit.reduce((s, c) => s + c[0], 0) / hit.length;
        const cy = hit.reduce((s, c) => s + c[1], 0) / hit.length;
        const cz = hit.reduce((s, c) => s + c[2], 0) / hit.length;
        groundY = cy - (normal.x * (pos.x - cx) + normal.z * (pos.z - cz)) / normal.y;
        airborne = 0;
      } else {
        airborne++;
      }
      fwd.set(0, 0, 1).applyQuaternion(quat);
      fwd.addScaledVector(normal, -fwd.dot(normal)).normalize();
      side.crossVectors(normal, fwd).normalize();
      basis.makeBasis(side, normal, fwd);
      mesh.quaternion.setFromRotationMatrix(basis);
      mesh.position.set(pos.x, groundY + 0.025, pos.z);
      // vervaagt als de auto van de grond komt
      const height = Math.max(0, pos.y - groundY);
      mesh.material.opacity = airborne > 30 ? 0 : 0.75 * strength * Math.max(0, 1 - height * 2.5);
    },
    dispose() {
      geo.dispose();
      mat.dispose();
      tex.dispose();
    },
  };
}
