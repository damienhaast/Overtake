import { WebGPURenderer, AgXToneMapping, SRGBColorSpace, PCFShadowMap, Scene, PerspectiveCamera } from 'three/webgpu';
import { RENDER } from '../config';

export interface RenderContext {
  renderer: WebGPURenderer;
  scene: Scene;
  camera: PerspectiveCamera;
  backend: 'WebGPU' | 'WebGL2';
  /** Naam van de videokaart, zoals de browser die doorgeeft ('' als onbekend). */
  gpu: string;
  /** Renderschaal (× native) en bovengrens voor devicePixelRatio (instellingenmenu). */
  setResolution(scale: number, maxPixelRatio: number): void;
  /** Extra factor op de renderschaal (render/frameRate.ts). */
  setAutoScale(factor: number): void;
}

/**
 * Altijd de snelste GPU vragen: op een laptop met twee videokaarten (bv. Intel/AMD + NVIDIA RTX)
 * kiest de browser anders vaak de zuinige geïntegreerde GPU.
 */
const POWER: GPUPowerPreference = 'high-performance';

/**
 * Probeert WebGPU (adapter met high-performance) en valt terug op WebGL2. Het adapter/de context
 * maken we zelf: three.js geeft `powerPreference` niet door aan de WebGL2-context, en zo kunnen we
 * ook de naam van de GPU uitlezen.
 * Forceer WebGL2 met `?webgl` in de URL.
 */
export async function createRenderContext(container: HTMLElement): Promise<RenderContext> {
  const forceWebGL = new URLSearchParams(location.search).has('webgl');
  const gpuDevice = forceWebGL ? null : await requestWebGPUDevice();

  let renderer: WebGPURenderer;
  let gpu: string;
  if (gpuDevice) {
    // Geen MSAA: alles gaat via de post-pipeline (bloom) met eigen buffers.
    renderer = new WebGPURenderer({ antialias: false, device: gpuDevice.device, trackTimestamp: true });
    gpu = gpuDevice.name;
  } else {
    const canvas = document.createElement('canvas');
    const context = canvas.getContext('webgl2', {
      powerPreference: POWER,
      antialias: false,
      alpha: true,
      depth: true,
      stencil: false,
    });
    if (!context) throw new Error('Deze browser ondersteunt geen WebGPU of WebGL2.');
    renderer = new WebGPURenderer({ antialias: false, forceWebGL: true, canvas, context, trackTimestamp: true });
    gpu = webglGpuName(context);
  }

  // trackTimestamp (hierboven): GPU-tijd per frame meten voor de belasting in de FPS-teller.
  let resScale = 1;
  let autoScale = 1;
  let maxRatio = RENDER.maxPixelRatio;
  const applySize = () => {
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, maxRatio) * resScale * autoScale);
    renderer.setSize(window.innerWidth, window.innerHeight);
  };
  const setResolution = (scale: number, maxPixelRatio: number) => {
    resScale = scale;
    maxRatio = maxPixelRatio;
    if (window.innerWidth > 0 && window.innerHeight > 0) applySize();
  };
  const setAutoScale = (factor: number) => {
    autoScale = factor;
    if (window.innerWidth > 0 && window.innerHeight > 0) applySize();
  };
  applySize();
  renderer.toneMapping = AgXToneMapping;
  renderer.outputColorSpace = SRGBColorSpace;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = PCFShadowMap; // de zon gebruikt een eigen filter (shadowFilter.ts)
  container.appendChild(renderer.domElement);

  await renderer.init();
  const backend = (renderer.backend as { isWebGPUBackend?: boolean }).isWebGPUBackend ? 'WebGPU' : 'WebGL2';

  const scene = new Scene();
  const camera = new PerspectiveCamera(60, window.innerWidth / window.innerHeight, 0.1, 2000);

  window.addEventListener('resize', () => {
    if (window.innerWidth === 0 || window.innerHeight === 0) return; // ingeklapt venster
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
    applySize(); // ook bij verslepen naar een ander scherm (andere devicePixelRatio)
  });

  return { renderer, scene, camera, backend, gpu, setResolution, setAutoScale };
}

/** WebGPU-device op de high-performance adapter, of null als WebGPU niet beschikbaar is. */
async function requestWebGPUDevice(): Promise<{ device: GPUDevice; name: string } | null> {
  if (!navigator.gpu) return null;
  try {
    // 'compatibility' zoals three.js zelf: werkt ook op oudere telefoons; een volwaardige adapter
    // geeft dan gewoon de 'core-features-and-limits'-feature mee.
    // Chrome negeert powerPreference op Windows (en waarschuwt erover): daar bepaalt Windows welke
    // GPU de browser krijgt (Instellingen → Systeem → Beeldscherm → Graphics → browser op "Hoge prestaties").
    const isWindows = /Windows/.test(navigator.userAgent);
    const adapter = await navigator.gpu.requestAdapter({
      ...(isWindows ? {} : { powerPreference: POWER }),
      featureLevel: 'compatibility',
    } as GPURequestAdapterOptions);
    if (!adapter) return null;
    // Hogere limieten dan de standaard (16 textures per shader): de auto gebruikt veel textures per materiaal.
    const device = await adapter.requestDevice({
      requiredFeatures: [...adapter.features] as GPUFeatureName[],
      requiredLimits: {
        maxSampledTexturesPerShaderStage: adapter.limits.maxSampledTexturesPerShaderStage,
        maxSamplersPerShaderStage: adapter.limits.maxSamplersPerShaderStage,
      },
    });
    const info = adapter.info;
    const name = info.description || [info.vendor, info.architecture].filter(Boolean).join(' ');
    return { device, name };
  } catch (err) {
    console.warn('[overtake] WebGPU niet beschikbaar, terugval op WebGL2:', err);
    return null;
  }
}

function webglGpuName(gl: WebGL2RenderingContext): string {
  const ext = gl.getExtension('WEBGL_debug_renderer_info');
  const name = String(gl.getParameter(ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER) ?? '');
  // "ANGLE (NVIDIA, NVIDIA GeForce RTX 4060 Laptop GPU (0x000028E0) Direct3D11 vs_5_0 ps_5_0, D3D11)"
  // → "NVIDIA GeForce RTX 4060 Laptop GPU"
  if (!name.startsWith('ANGLE (')) return name.trim();
  const parts = name.slice(7, -1).split(', ');
  const device = parts[1] ?? parts[0];
  return device
    .replace(/\s*\(0x[0-9a-f]+\).*$/i, '') // PCI-id en alles daarna
    .replace(/\s+(Direct3D|OpenGL|Vulkan)\b.*$/i, '')
    .replace(/^ANGLE Metal Renderer:\s*/, '')
    .trim();
}
