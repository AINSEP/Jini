import { bestEffort } from '@jini-ai/core/errors/idioms';
import { createConsoleLogger } from '@jini-ai/core/primitives';
import { OfficeError } from '../core/errors.js';

const captureLogger = createConsoleLogger({ prefix: '[office-slides]' });

export function closeInterruptedSlideCapture(close: () => Promise<void>): Promise<void> {
  return bestEffort({ work: () => Promise.resolve().then(close), step: 'Close interrupted slide capture', logger: captureLogger });
}

// A load already allows 5 s each for fonts and images, then for zoom. The default leaves room beyond
// those, and for printing or capturing a slide with large images at double scale.
export const defaultStepTimeoutMs = 30_000;

export type CaptureStep = 'open' | 'load' | 'screenshot' | 'print' | 'read-text';

export class SlideCaptureTimeout extends OfficeError {
  constructor(readonly step: CaptureStep, readonly timeoutMs: number, readonly slide?: number) {
    super('io-failed', `Slide capture step "${step}"${slide === undefined ? '' : ` on slide ${slide}`} timed out after ${timeoutMs} ms.`);
  }
}

/** The capture adapter does not know which slide it holds, so the renderer adds the number. */
export async function onSlide<T>(slide: number, work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof SlideCaptureTimeout) throw new SlideCaptureTimeout(error.step, error.timeoutMs, slide);
    throw error;
  }
}

/** A step that runs out of time closes the capture, which is then unusable. Later steps fail at once. */
export function stepLimit(timeoutMs: number, close: () => Promise<void>) {
  let expired: SlideCaptureTimeout | undefined;
  return <T>(step: CaptureStep, work: () => Promise<T>) => new Promise<T>((resolve, reject) => {
    // A timed-out capture has already started closing and cannot accept more work.
    if (expired) { reject(expired); return; }
    const timer = setTimeout(() => {
      expired = new SlideCaptureTimeout(step, timeoutMs);
      // Cleanup failures must not replace the deadline error or escape as unhandled rejections.
      void closeInterruptedSlideCapture(close);
      reject(expired);
    }, timeoutMs);
    Promise.resolve().then(work).then(resolve, reject).finally(() => clearTimeout(timer));
  });
}
