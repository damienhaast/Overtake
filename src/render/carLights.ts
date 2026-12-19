import type { Mesh, MeshPhysicalMaterial, Object3D } from 'three/webgpu';

/**
 * Koplampen, dagrijverlichting, achterlichten en remlicht.
 *  - Geen echte lichtbronnen: de koplampen gloeien alleen via hun eigen emissiemateriaal uit Blender
 *    (Emission-Headlights) en verlichten de weg niet.
 *  - De dunne LED-strip in de koplampunits (materiaal Blue-Light) is de dagrijverlichting: altijd aan.
 *  - De lichtbalken achter (materiaal Red-Emission) gloeien rood, feller bij remmen.
 *  - Het derde remlicht boven de achterruit (materiaal Brake-Light) is uit en gaat alleen aan bij
 *    remmen, even fel als de achterlichten dan.
 * De witte koplamp-emissie (Emission-Headlights) brandt altijd. Overdag (night = false) zijn de
 * achterlichten uit; achter gaan de lichtbalken plus het derde remlicht alleen aan bij remmen.
 */
/**
 * Felheid van de lichtbalken achter. Bloom begint pas boven de drempel (menu → Stijl → Gloed) en puur rood
 * telt maar voor ~21% mee, dus rood moet ruim boven 4 zitten om te gloeien. Achterlicht: zachte
 * gloed; remlicht: duidelijk feller met een grote bloom. Een snufje groen/blauw maakt de kern bij
 * felle stand iets warmer (zoals echte LED's die 'heet' lijken), zonder roze te worden.
 */
const GLOW = { tail: 7, brake: 26 };
const TAIL_COLOR = [1.0, 0.045, 0.02] as const;
const TAIL_MATERIAL = 'Red-Emission';
const BRAKE_MATERIAL = 'Brake-Light';
const HEAD_MATERIAL = 'Emission-Headlights';

/** `visual`: de eigen auto, of een kopie (andere spelers online) met eigen materialen. */
export function createCarLights(visual: { root: Object3D }, night: boolean) {
  // Achterlichten: de lichtbalken in de achterlichtunits hebben in Blender het materiaal
  // 'Red-Emission'. De felheid regelen we hier: gedimd tijdens het rijden, fel bij remmen.
  // Gewone emissive + emissiveIntensity per materiaal (geen gedeelde TSL-uniform: twee materialen met
  // dezelfde node-opbouw delen hun shader, en dan kreeg het derde remlicht de achterlicht-waarde mee).
  const tails = new Set<MeshPhysicalMaterial>();
  const brakes = new Set<MeshPhysicalMaterial>(); // derde remlicht: uit tot je remt
  visual.root.traverse((o) => {
    const m = o as Mesh;
    if (!m.isMesh) return;
    for (const mat of Array.isArray(m.material) ? m.material : [m.material]) {
      // Witte koplamp-emissie (Emission-Headlights) blijft altijd aan, ook overdag.
      if (mat.name === HEAD_MATERIAL) continue;
      const set = mat.name === TAIL_MATERIAL ? tails : mat.name === BRAKE_MATERIAL ? brakes : null;
      if (!set) continue;
      const pm = mat as MeshPhysicalMaterial;
      pm.emissive.setRGB(...TAIL_COLOR);
      pm.emissiveMap = null;
      pm.emissiveIntensity = set === tails && night ? GLOW.tail : 0;
      pm.needsUpdate = true;
      set.add(pm);
    }
  });
  if (!brakes.size) console.info(`[overtake] geen '${BRAKE_MATERIAL}' in het model: geen derde remlicht`);

  return {
    /** Remlicht: rem-invoer 0..1. */
    update(brake: number) {
      const braking = brake > 0.05;
      for (const m of tails) m.emissiveIntensity = braking ? GLOW.brake : night ? GLOW.tail : 0;
      for (const m of brakes) m.emissiveIntensity = braking ? GLOW.brake : 0;
    },
  };
}
