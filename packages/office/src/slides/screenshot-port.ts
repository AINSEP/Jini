import { slideSize } from '../slides.js';
import type { SlideCapture } from './slide-ports.js';
import { ToolInputError } from '@jini-ai/core';

export const slideReady = 'Promise.race([Promise.all([document.fonts.ready,...Array.from(document.images, i => i.decode().catch(() => {}))]),new Promise(r => setTimeout(r,5000))]).then(() => true)';

export function bindSlideScreenshot({ capture, scale, signal }: {
  capture: (signal?: AbortSignal | undefined) => Promise<Uint8Array>; scale: number; signal?: AbortSignal | undefined;
}): SlideCapture['captureScreenshot'] {
  // The authorized surface is one fixed-size slide. It has no published DOM handles.
  return async ({ handle }, options) => {
    if (handle !== undefined) throw new ToolInputError({ message: 'Slide capture supports the whole slide, not an element handle.' });
    const active = options?.signal ?? signal;
    active?.throwIfAborted();
    const bytes = await capture(active);
    active?.throwIfAborted();
    return { bytes, mime: 'image/png', width: slideSize.width * scale, height: slideSize.height * scale };
  };
}
