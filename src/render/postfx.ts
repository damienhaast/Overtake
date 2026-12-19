import { RenderPipeline, Vector3, type PerspectiveCamera, type Scene, type WebGPURenderer } from 'three/webgpu';
import { bloom } from 'three/addons/tsl/display/BloomNode.js';
import { dot, max, mix, pass, pow, uniform, vec3, vec4 } from 'three/tsl';
import type { Node } from 'three/webgpu';

/** Wat de opbouw van de pipeline bepaalt (wijzigen = opnieuw opbouwen). */
export interface PostFxStructure {
  /** MSAA 4× op de scene-pass. */
  antialias: boolean;
  /** Bloom-pass aanwezig. */
  bloom: boolean;
}

/** Kleur en gloed: uniforms, live aan te passen zonder iets opnieuw te bouwen. */
export interface PostFxLook {
  /** Kleurcorrectie vóór de tone mapping: verzadiging en kleurtint (vermenigvuldiger per kanaal). */
  saturation: number;
  tint: readonly [number, number, number];
  /** Contrast rond middengrijs (1 = neutraal). */
  contrast: number;
  /** Bloom: sterkte en vanaf welke lineaire helderheid iets gloeit. */
  bloomStrength: number;
  bloomThreshold: number;
}

/**
 * Beeld zonder camera-effecten: één scene-pass (met MSAA), optioneel bloom, en een kleurcorrectie
 * (contrast, verzadiging, tint) vóór de tone mapping. Geen TRAA, AO-pass of vignet.
 * De tone mapping zelf (AgX/ACES/…) is renderer.toneMapping: de pipeline ziet een wissel vanzelf.
 */
export function createPostFx(
  renderer: WebGPURenderer,
  scene: Scene,
  camera: PerspectiveCamera,
  o: PostFxStructure,
) {
  const uContrast = uniform(1);
  const uSaturation = uniform(1);
  const uTint = uniform(new Vector3(1, 1, 1));

  const scenePass = pass(scene, camera, { samples: o.antialias ? 4 : 0 });
  let result: Node<'vec3'> = scenePass.getTextureNode('output').rgb;
  const bloomPass = o.bloom ? bloom(scenePass.getTextureNode('output'), 0.3, 0.45, 1) : null;
  if (bloomPass) result = result.add(bloomPass.rgb);

  // Lineair (vóór de tone mapping): contrast op de helderheid, kleur blijft gelijk.
  const lum = max(dot(result, vec3(0.2126, 0.7152, 0.0722)), 1e-5);
  result = result.mul(pow(lum.div(0.18), uContrast.sub(1)));
  const lum2 = dot(result, vec3(0.2126, 0.7152, 0.0722));
  result = mix(vec3(lum2), result, uSaturation).mul(uTint);

  const pipeline = new RenderPipeline(renderer);
  pipeline.outputNode = vec4(result, 1);

  return {
    setLook(l: PostFxLook) {
      uContrast.value = l.contrast;
      uSaturation.value = l.saturation;
      uTint.value.set(...l.tint);
      if (bloomPass) {
        bloomPass.strength.value = l.bloomStrength;
        bloomPass.threshold.value = l.bloomThreshold;
      }
    },
    /** Alle shaders van de scene alvast bouwen, tegelijk en precies voor deze pass (laadscherm). */
    compile() {
      return scenePass.compileAsync(renderer);
    },
    render() {
      pipeline.render();
    },
    dispose() {
      pipeline.dispose();
      bloomPass?.dispose();
      scenePass.dispose();
    },
  };
}
