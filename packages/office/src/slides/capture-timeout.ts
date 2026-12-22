import { OfficeError } from '../core/errors.js';

export type CaptureStep = 'load' | 'screenshot' | 'print' | 'read-text';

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
    if (expired) { reject(expired); return; }
    const timer = setTimeout(() => {
      expired = new SlideCaptureTimeout(step, timeoutMs);
      reject(expired);
      void close();
    }, timeoutMs);
    work().then(resolve, reject).finally(() => clearTimeout(timer));
  });
}
