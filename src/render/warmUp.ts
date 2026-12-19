import type { Object3D, WebGPURenderer } from 'three/webgpu';

/**
 * Tekent achter het laadscherm één keer alles wat er in het spel voorbij kan komen: ook wat buiten
 * beeld of nog verborgen is (`hidden`, bv. de ghost). De videokaart maakt shaders en textures pas bij
 * het eerste gebruik; zonder dit gebeurt dat tijdens het rijden (de ghost gaf een stilstand van ~2 s).
 */
export async function warmUp(renderer: WebGPURenderer, scene: Object3D, hidden: Object3D[], view: { compile(): Promise<void>; render(): void }) {
  const culled: Object3D[] = [];
  scene.traverse((o) => {
    if (!o.frustumCulled) return;
    o.frustumCulled = false;
    culled.push(o);
  });
  const shown = hidden.filter((o) => !o.visible);
  for (const o of shown) o.visible = true;
  await view.compile();
  view.render();
  for (const o of shown) o.visible = false;
  for (const o of culled) o.frustumCulled = true;
  // Wachten tot de videokaart echt klaar is, anders valt de wachttijd alsnog in het spel.
  const device = (renderer.backend as unknown as { device?: GPUDevice }).device;
  await device?.queue.onSubmittedWorkDone();
}
