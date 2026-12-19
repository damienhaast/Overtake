import type { WebGPURenderer } from 'three/webgpu';

/** Tijdstempels per gemeten frame: vier per opdrachtreeks (three.js verstuurt er ~15 per frame). */
const MAX_QUERIES = 512;
const PER_SUBMIT = 4;
const READBACKS = 4;
/** Eén op de zoveel frames meten: het meten zelf kost dan vrijwel niets. */
const SAMPLE_EVERY = 4;
/** GPUBufferUsage en GPUMapMode uit de WebGPU-specificatie (ontbreken als waarde in de types). */
const USAGE = { mapRead: 0x1, copySrc: 0x4, copyDst: 0x8, queryResolve: 0x200 };
const MAP_MODE_READ = 0x1;

interface Backend {
  isWebGPUBackend?: boolean;
  trackTimestamp: boolean;
  device: GPUDevice;
}

/**
 * GPU-tijd per frame (WebGPU). De tijdstempels ván een render-pass (zo meet three.js) kloppen niet op
 * een RTX: het beginstempel komt pas als een groot deel van de pass al gedaan is, en het eindstempel
 * vóór het samenvoegen van de MSAA-samples. Een hoofdpass van 3 ms leek zo 0,13 ms te duren.
 *
 * Daarom zetten we om elke opdrachtreeks (queue.submit) heen een lege pass met een eigen stempel, en
 * tellen we de tijd van de eerste tot de laatste. Wachten op de processor (tussen twee reeksen) telt
 * niet mee.
 */
export class GpuTimer {
  /** Uit (teller verborgen): er wordt niets gemeten. */
  enabled = true;
  private readonly querySet: GPUQuerySet;
  private readonly resolveBuffer: GPUBuffer;
  private readonly free: GPUBuffer[] = [];
  private readonly submit: GPUQueue['submit'];
  private sampling = false;
  private frame = 0;
  private used = 0;
  private disposed = false;
  private ms = 0;
  private samples = 0;

  /** null als de browser geen timestamps heeft of op WebGL2 draait. */
  static create(renderer: WebGPURenderer): GpuTimer | null {
    const backend = renderer.backend as unknown as Backend;
    if (!backend.isWebGPUBackend || !backend.device.features.has('timestamp-query')) return null;
    backend.trackTimestamp = false; // de stempels van three.js zelf zijn niet nodig
    return new GpuTimer(backend.device);
  }

  private constructor(private readonly device: GPUDevice) {
    const size = MAX_QUERIES * 8;
    this.querySet = device.createQuerySet({ type: 'timestamp', count: MAX_QUERIES });
    this.resolveBuffer = device.createBuffer({ size, usage: USAGE.queryResolve | USAGE.copySrc });
    for (let i = 0; i < READBACKS; i++)
      this.free.push(device.createBuffer({ size, usage: USAGE.copyDst | USAGE.mapRead }));

    const queue = device.queue;
    this.submit = queue.submit.bind(queue);
    queue.submit = (buffers) => {
      if (!this.sampling || this.used + PER_SUBMIT > MAX_QUERIES) return this.submit(buffers);
      const before = this.stamp();
      return this.submit([before, ...buffers, this.stamp()]);
    };
  }

  /** Lege pass die alleen twee tijdstempels zet. */
  private stamp() {
    const encoder = this.device.createCommandEncoder();
    encoder
      .beginComputePass({
        timestampWrites: { querySet: this.querySet, beginningOfPassWriteIndex: this.used, endOfPassWriteIndex: this.used + 1 },
      })
      .end();
    this.used += 2;
    return encoder.finish();
  }

  /** Aan het eind van elk frame: tijdstempels ophalen (komen een paar frames later binnen). */
  endFrame() {
    if (this.disposed) return;
    const count = this.used;
    this.used = 0;
    const buffer = count ? this.free.pop() : undefined;
    if (buffer) this.read(buffer, count);
    // Geen buffer vrij = de videokaart loopt achter: dan het volgende frame overslaan.
    this.sampling = this.enabled && this.free.length > 0 && ++this.frame % SAMPLE_EVERY === 0;
  }

  private read(buffer: GPUBuffer, count: number) {
    const bytes = count * 8;
    const encoder = this.device.createCommandEncoder();
    encoder.resolveQuerySet(this.querySet, 0, count, this.resolveBuffer, 0);
    encoder.copyBufferToBuffer(this.resolveBuffer, 0, buffer, 0, bytes);
    this.submit([encoder.finish()]);
    buffer.mapAsync(MAP_MODE_READ, 0, bytes).then(
      () => {
        this.add(new BigUint64Array(buffer.getMappedRange(0, bytes)));
        buffer.unmap();
        this.free.push(buffer);
      },
      () => {}, // opgeruimd of device kwijt
    );
  }

  /** Gemiddelde GPU-tijd (ms) per frame sinds de vorige keer, of null als er niets gemeten is. */
  take() {
    const avg = this.samples ? this.ms / this.samples : null;
    this.ms = this.samples = 0;
    return avg;
  }

  /** Per reeks: van het eerste stempel ervoor tot het laatste erna; overlap niet dubbel tellen. */
  private add(times: BigUint64Array) {
    let busy = 0n;
    let end = 0n;
    for (let i = 0; i + PER_SUBMIT <= times.length; i += PER_SUBMIT) {
      const from = times[i] > end ? times[i] : end;
      const to = times[i + PER_SUBMIT - 1];
      if (times[i] === 0n || to <= from) continue;
      busy += to - from;
      end = to;
    }
    if (busy === 0n) return;
    this.ms += Number(busy) / 1e6;
    this.samples++;
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.sampling = false;
    this.device.queue.submit = this.submit;
    this.querySet.destroy();
    this.resolveBuffer.destroy();
    for (const b of this.free) b.destroy();
  }
}
