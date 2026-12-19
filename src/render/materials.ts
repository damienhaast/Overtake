import type { Material, MeshStandardMaterial } from 'three/webgpu';

/**
 * De materialen komen zoals ze uit Blender zijn geëxporteerd (Principled BSDF → glTF PBR).
 * Alleen het glas van de lampen wordt hier nog gladder gezet. De lichtfelheid van de
 * achterlichten/het remlicht zit in carLights.ts.
 */
const LAMP_OVERRIDES: [prefix: string, roughness: number][] = [
  ['Headlight', 0.04],
  ['Glass-Taillight', 0.04],
];

export function applyLampMaterials(materials: Iterable<Material>) {
  for (const m of materials) {
    const roughness = LAMP_OVERRIDES.find(([prefix]) => m.name.startsWith(prefix))?.[1];
    if (roughness === undefined) continue;
    (m as MeshStandardMaterial).roughness = roughness;
    m.needsUpdate = true;
  }
}
