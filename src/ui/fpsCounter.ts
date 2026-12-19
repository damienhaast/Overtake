import { Vector2, type WebGPURenderer } from 'three/webgpu';
import { GpuTimer } from '../render/gpuTimer';

/**
 * Kleine teller middenboven:
 *   regel 1: FPS (gemiddelde over ~0,5 s) / schermsnelheid, en frametijd, plus de traagste frame in die periode
 *   regel 2: belasting van CPU en GPU als percentage van de frametijd
 *   regel 3: renderresolutie (pixels in de drawing buffer), backend en videokaart
 *
 * Een browser mag het systeemgebruik niet uitlezen; we meten daarom wat het spel zelf kost:
 *  - CPU: tijd die de game-loop (physics, audio, render-opdrachten) op de main thread bezig is.
 *  - GPU: tijd die de videokaart aan onze render-passes besteedt (render/gpuTimer.ts; op WebGL2 de timer van three.js).
 * 100% betekent: die kant is de bottleneck en houdt de framerate tegen.
 */
export class FpsCounter {
  private readonly el: HTMLDivElement;
  private readonly fpsLine: HTMLDivElement;
  private readonly loadLine: HTMLDivElement;
  private readonly resLine: HTMLDivElement;
  private readonly gpuTimer: GpuTimer | null;
  private readonly size = new Vector2();
  private frames = 0;
  private elapsed = 0;
  private worst = 0;
  private cpuMs = 0;
  private gpuMs = 0;
  private gpuSamples = 0;
  /** Geen timestamp-queries beschikbaar (bv. WebGL2 zonder timer-extensie). */
  private gpuUnsupported = false;
  /** Verversingssnelheid van het scherm (Hz), 0 = onbekend. */
  refreshRate = 0;

  constructor(
    parent: HTMLElement,
    private readonly renderer: WebGPURenderer,
    private readonly info: { backend: string; gpu: string },
    private readonly interval = 0.5,
  ) {
    this.gpuTimer = GpuTimer.create(renderer);
    this.el = document.createElement('div');
    this.el.className = 'fps-counter';
    this.el.setAttribute('aria-hidden', 'true');
    this.fpsLine = document.createElement('div');
    this.fpsLine.textContent = '-- FPS';
    this.loadLine = document.createElement('div');
    this.loadLine.className = 'fps-counter__load';
    this.resLine = document.createElement('div');
    this.resLine.className = 'fps-counter__res';
    this.el.append(this.fpsLine, this.loadLine, this.resLine);
    parent.appendChild(this.el);
  }

  /** Aanroepen met de echte (niet-geclampte) frametijd in seconden, aan het begin van een frame. */
  update(dt: number) {
    this.frames++;
    this.elapsed += dt;
    if (dt > this.worst) this.worst = dt;
    if (this.elapsed < this.interval) return;

    const fps = this.frames / this.elapsed;
    const avgMs = (this.elapsed / this.frames) * 1000;
    this.fpsLine.textContent = `${Math.round(fps)}${this.refreshRate ? ` / ${this.refreshRate}` : ''} FPS · ${avgMs.toFixed(1)} ms (max ${(this.worst * 1000).toFixed(1)})`;
    this.el.dataset.level = fps >= 55 ? 'good' : fps >= 30 ? 'ok' : 'bad';

    const pct = (ms: number) => `${Math.min(100, Math.round((ms / (this.elapsed * 1000)) * 100))}%`;
    const cpuFrame = this.cpuMs / this.frames;
    let gpu = 'GPU n.v.t.';
    const gpuFrame = this.gpuTimer ? this.gpuTimer.take() : this.gpuSamples > 0 ? this.gpuMs / this.gpuSamples : null;
    if (gpuFrame !== null) {
      // GPU-tijd per frame × aantal frames ≈ totale GPU-tijd in deze periode.
      gpu = `GPU ${pct(gpuFrame * this.frames)} (${gpuFrame.toFixed(1)} ms)`;
    } else if (!this.gpuUnsupported) {
      gpu = 'GPU …';
    }
    this.loadLine.textContent = `CPU ${pct(this.cpuMs)} (${cpuFrame.toFixed(1)} ms) · ${gpu}`;

    const { x, y } = this.renderer.getDrawingBufferSize(this.size);
    const scale = this.renderer.getPixelRatio();
    const gpuName = this.info.gpu ? ` · ${this.info.gpu}` : '';
    this.resLine.textContent = `${x}×${y} (${scale.toFixed(2)}×) · ${this.info.backend}${gpuName}`;

    this.frames = 0;
    this.elapsed = 0;
    this.worst = 0;
    this.cpuMs = 0;
    this.gpuMs = 0;
    this.gpuSamples = 0;
  }

  /**
   * Aanroepen aan het eind van een frame met de CPU-tijd van dat frame (ms). Vraagt ook de
   * GPU-tijd op; die komt asynchroon binnen (een paar frames later), dus we middelen per periode.
   * Altijd resolven, ook als de teller verborgen is: anders loopt de query-pool vol.
   */
  endFrame(cpuMs: number) {
    this.cpuMs += cpuMs;
    if (this.gpuTimer) return this.gpuTimer.endFrame();
    if (this.gpuUnsupported) return;
    this.renderer
      .resolveTimestampsAsync('render')
      .then((ms) => {
        if (typeof ms === 'number' && ms > 0) {
          this.gpuMs += ms;
          this.gpuSamples++;
        } else if (ms === undefined) {
          this.gpuUnsupported = true; // geen query-pool: timestamps niet ondersteund
        }
      })
      .catch(() => (this.gpuUnsupported = true));
  }

  get visible() {
    return !this.el.hidden;
  }

  set visible(v: boolean) {
    this.el.hidden = !v;
    if (this.gpuTimer) this.gpuTimer.enabled = v;
  }

  dispose() {
    this.gpuTimer?.dispose();
    this.el.remove();
  }
}
