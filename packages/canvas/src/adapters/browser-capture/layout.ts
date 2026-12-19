import { ToolInputError } from '@jini-ai/core';
import type { CanvasLayoutMeasurement } from '../../contracts.js';
import type { CanvasLayoutPort } from '../../ports.js';
import { captureDeadline, type CaptureDeadline } from './deadline.js';
import { createCaptureFrame, loadCaptureFrame, type CaptureViewport } from './frame.js';

export interface BrowserLayoutSource {
  /** Authorized, script-free HTML for one screen revision. */
  readonly html: string;
  readonly viewport: CaptureViewport;
  /** Optional revision fence, checked before and after measuring. */
  readonly assertCurrent?: (options: { signal: AbortSignal }) => boolean | Promise<boolean>;
}

export interface BrowserLayoutEnvironment {
  readonly document: Document;
  /** Resolve the screen document the host has already authorized for this measurement. */
  readonly resolveSource: (required: { readonly screenId: string }, options: { signal: AbortSignal }) =>
    BrowserLayoutSource | Promise<BrowserLayoutSource>;
}

export interface BrowserLayoutLimits {
  readonly timeoutMs?: number;
  readonly maxHandles?: number;
}

const MAX_TIMEOUT_MS = 15_000;
const MAX_VIEWPORT_DIMENSION = 4096;
const MAX_HANDLE_LENGTH = 300;
const MAX_HANDLES = 500;

function timeout(value: number | undefined): number {
  if (value === undefined) return MAX_TIMEOUT_MS;
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new ToolInputError({ message: 'Layout timeout must be a positive whole number of milliseconds. Details: canvas.layout.timeout' });
  }
  return Math.min(value, MAX_TIMEOUT_MS);
}

function handleLimit(value: number | undefined): number {
  if (value === undefined) return MAX_HANDLES;
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new ToolInputError({ message: 'Layout handle limit must be a positive whole number. Details: canvas.layout.handles' });
  }
  return Math.min(value, MAX_HANDLES);
}

function validViewport({ width, height }: CaptureViewport): boolean {
  return [width, height].every(side => Number.isInteger(side) && side >= 1 && side <= MAX_VIEWPORT_DIMENSION);
}

function validHandle(handle: string): void {
  if (typeof handle !== 'string' || handle.length === 0 || handle.length > MAX_HANDLE_LENGTH || /[\u0000-\u001f\u007f]/u.test(handle)) {
    throw new ToolInputError({ message: 'Layout measurement needs a published element handle. Details: canvas.layout.handle' });
  }
}

function requestedHandles(handles: readonly string[], maxHandles: number): readonly string[] {
  if (handles.length === 0 || handles.length > maxHandles) {
    throw new ToolInputError({ message: `Layout measurement takes 1 to ${maxHandles} handles. Details: canvas.layout.handles` });
  }
  if (new Set(handles).size !== handles.length) {
    throw new ToolInputError({ message: 'Layout measurement handles must be unique. Details: canvas.layout.duplicate-handle' });
  }
  for (const handle of handles) validHandle(handle);
  return handles;
}

function elementFor({ doc, handle }: { doc: Document; handle: string }): Element {
  // Compare the attribute instead of interpolating the handle into a selector.
  const nodes = [...doc.querySelectorAll('[data-agent-element]')].filter(node => node.getAttribute('data-agent-element') === handle);
  if (nodes.length !== 1) {
    throw new ToolInputError({ message: `Layout measurement needs exactly one element for the published handle, but found ${nodes.length}. Details: canvas.layout.handle-count` });
  }
  return nodes[0]!;
}

async function assertCurrent(source: BrowserLayoutSource, deadline: CaptureDeadline): Promise<void> {
  const verify = source.assertCurrent;
  if (!verify) return;
  deadline.check();
  const current = await deadline.wait(Promise.resolve(verify({ signal: deadline.signal })));
  if (!current) {
    throw new ToolInputError({ message: 'The design screen changed during layout measurement. Reload the current revision and measure again. Details: canvas.layout.stale' });
  }
  deadline.check();
}

function measured({ doc, handles }: { doc: Document; handles: readonly string[] }): readonly CanvasLayoutMeasurement[] {
  const scrollX = doc.defaultView?.scrollX ?? 0;
  const scrollY = doc.defaultView?.scrollY ?? 0;
  return handles.map((handle) => {
    const rect = elementFor({ doc, handle }).getBoundingClientRect();
    // Document coordinates match capture geometry even if parsing scrolled the frame.
    return { handle, box: { x: rect.left + scrollX, y: rect.top + scrollY, width: rect.width, height: rect.height } };
  });
}

/** Measure handled elements inside the same offline, script-free frame used by capture. */
export function createBrowserLayout({ document, resolveSource }: BrowserLayoutEnvironment, options: BrowserLayoutLimits = {}): CanvasLayoutPort {
  const timeoutMs = timeout(options.timeoutMs);
  const maxHandles = handleLimit(options.maxHandles);
  return {
    async measure({ screenId, handles }, optional = {}): Promise<readonly CanvasLayoutMeasurement[]> {
      const requested = requestedHandles(handles, maxHandles);
      const deadline = captureDeadline(timeoutMs, {
        ...optional,
        timeoutMessage: 'The document took too long to measure. Measure fewer elements or raise the timeout. Details: canvas.layout.timeout',
      });
      try {
        deadline.check();
        const source = await deadline.wait(Promise.resolve(resolveSource({ screenId }, { signal: deadline.signal })));
        if (!validViewport(source.viewport)) {
          throw new ToolInputError({ message: 'Layout viewport sides must be whole CSS pixels between 1 and 4096. Details: canvas.layout.viewport' });
        }
        await assertCurrent(source, deadline);
        const frame = createCaptureFrame({ document, viewport: source.viewport, html: source.html });
        try {
          const doc = await loadCaptureFrame({ body: document.body, frame, deadline });
          await deadline.wait(doc.fonts?.ready ?? Promise.resolve());
          const result = measured({ doc, handles: requested });
          await assertCurrent(source, deadline);
          return result;
        } finally {
          frame.remove();
        }
      } finally {
        deadline.dispose();
      }
    },
  };
}
