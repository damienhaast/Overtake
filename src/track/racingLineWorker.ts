/// <reference lib="webworker" />
import { optimizedOffsets } from './racingLineModel';
import type { P3 } from './racingLineSolver';

/** Optimaliseert de ideale lijn op rondetijd buiten de hoofdthread (duurt een paar seconden). */
self.onmessage = (e: MessageEvent<{ center: P3[]; widths: number[] }>) => {
  const off = optimizedOffsets(e.data.center, e.data.widths);
  const out = Float32Array.from(off);
  (self as unknown as Worker).postMessage(out, [out.buffer]);
};
