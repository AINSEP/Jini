import { ToolInputError } from '@jini-ai/core';
import type { CanvasComputedInspection } from '../../contracts.js';
import type { CanvasInspectPort } from '../../ports.js';
import { captureDeadline, type CaptureDeadline } from './deadline.js';
import { createCaptureFrame, loadCaptureFrame, type CaptureViewport } from './frame.js';

export interface BrowserInspectSource {
  /** Authorized, script-free HTML for one screen revision. */
  readonly html: string;
  readonly viewport: CaptureViewport;
  /** Optional revision fence, checked before and after reading the element. */
  readonly assertCurrent?: (options: { signal: AbortSignal }) => boolean | Promise<boolean>;
}

export interface BrowserInspectEnvironment {
  readonly document: Document;
  /** Resolve the screen document the host has already authorized for this inspection. */
  readonly resolveSource: (required: { readonly screenId: string }, options: { signal: AbortSignal }) =>
    BrowserInspectSource | Promise<BrowserInspectSource>;
}

export interface BrowserInspectLimits {
  readonly timeoutMs?: number;
  /** Computed CSS properties to report. Defaults to a compact layout, spacing and typography set. */
  readonly styleProperties?: readonly string[];
}

const MAX_TIMEOUT_MS = 15_000;
const MAX_VIEWPORT_DIMENSION = 4096;
const MAX_HANDLE_LENGTH = 300;

export const DEFAULT_INSPECT_STYLES: readonly string[] = [
  'display', 'position', 'box-sizing', 'overflow', 'opacity', 'z-index',
  'width', 'height', 'min-width', 'min-height', 'max-width', 'max-height',
  'margin-top', 'margin-right', 'margin-bottom', 'margin-left',
  'padding-top', 'padding-right', 'padding-bottom', 'padding-left',
  'border-top-width', 'border-right-width', 'border-bottom-width', 'border-left-width', 'border-radius',
  'color', 'background-color',
  'font-family', 'font-size', 'font-weight', 'line-height', 'letter-spacing', 'text-align',
  'gap', 'flex-direction', 'flex-wrap', 'align-items', 'justify-content', 'grid-template-columns',
  'transform',
];

function timeout(value: number | undefined): number {
  if (value === undefined) return MAX_TIMEOUT_MS;
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new ToolInputError({ message: 'Inspect timeout must be a positive whole number of milliseconds. Details: canvas.inspect.timeout' });
  }
  return Math.min(value, MAX_TIMEOUT_MS);
}

function styleProperties(values: readonly string[] | undefined): readonly string[] {
  const list = [...new Set(values ?? DEFAULT_INSPECT_STYLES)];
  if (list.length === 0 || list.some(value => typeof value !== 'string' || value.trim() === '')) {
    throw new ToolInputError({ message: 'Inspect style properties must be non-empty CSS property names. Details: canvas.inspect.style-properties' });
  }
  return list;
}

function validViewport({ width, height }: CaptureViewport): boolean {
  return [width, height].every(side => Number.isInteger(side) && side >= 1 && side <= MAX_VIEWPORT_DIMENSION);
}

function validHandle(handle: string): void {
  if (typeof handle !== 'string' || handle.length === 0 || handle.length > MAX_HANDLE_LENGTH || /[\u0000-\u001f\u007f]/u.test(handle)) {
    throw new ToolInputError({ message: 'Inspect needs a published element handle. Details: canvas.inspect.handle' });
  }
}

function elementFor({ doc, handle }: { doc: Document; handle: string }): Element {
  // Compare the attribute instead of interpolating the handle into a selector.
  const nodes = [...doc.querySelectorAll('[data-agent-element]')].filter(node => node.getAttribute('data-agent-element') === handle);
  if (nodes.length !== 1) {
    throw new ToolInputError({ message: `Inspect needs exactly one element for the published handle, but found ${nodes.length}. Details: canvas.inspect.handle-count` });
  }
  return nodes[0]!;
}

async function assertCurrent(source: BrowserInspectSource, deadline: CaptureDeadline): Promise<void> {
  const verify = source.assertCurrent;
  if (!verify) return;
  deadline.check();
  const current = await deadline.wait(Promise.resolve(verify({ signal: deadline.signal })));
  if (!current) {
    throw new ToolInputError({ message: 'The design screen changed during inspection. Reload the current revision and inspect again. Details: canvas.inspect.stale' });
  }
  deadline.check();
}

function computedStyles({ view, element, properties }: {
  view: Window; element: Element; properties: readonly string[];
}): Readonly<Record<string, string>> {
  const computed = view.getComputedStyle(element);
  const styles: Record<string, string> = {};
  for (const property of properties) {
    const value = computed.getPropertyValue(property).trim();
    if (value) styles[property] = value;
  }
  return styles;
}

/** Measure one handled element inside the same offline, script-free frame used by capture. */
export function createBrowserInspect({ document, resolveSource }: BrowserInspectEnvironment, options: BrowserInspectLimits = {}): CanvasInspectPort {
  const timeoutMs = timeout(options.timeoutMs);
  const properties = styleProperties(options.styleProperties);
  return {
    async computed({ screenId, handle }, optional = {}): Promise<CanvasComputedInspection> {
      validHandle(handle);
      const deadline = captureDeadline(timeoutMs, {
        ...optional,
        timeoutMessage: 'The document took too long to inspect. Inspect a smaller element or raise the timeout. Details: canvas.inspect.timeout',
      });
      try {
        deadline.check();
        const source = await deadline.wait(Promise.resolve(resolveSource({ screenId }, { signal: deadline.signal })));
        if (!validViewport(source.viewport)) {
          throw new ToolInputError({ message: 'Inspect viewport sides must be whole CSS pixels between 1 and 4096. Details: canvas.inspect.viewport' });
        }
        await assertCurrent(source, deadline);
        const frame = createCaptureFrame({ document, viewport: source.viewport, html: source.html });
        try {
          const doc = await loadCaptureFrame({ body: document.body, frame, deadline });
          await deadline.wait(doc.fonts?.ready ?? Promise.resolve());
          const element = elementFor({ doc, handle });
          const view = doc.defaultView;
          if (!view) throw new ToolInputError({ message: 'The inspect document has no browsing context. Details: canvas.inspect.view' });
          const rect = element.getBoundingClientRect();
          const styles = computedStyles({ view, element, properties });
          await assertCurrent(source, deadline);
          // Report document coordinates, matching capture geometry, even if parsing scrolled the frame.
          return {
            box: { x: rect.left + view.scrollX, y: rect.top + view.scrollY, width: rect.width, height: rect.height },
            styles,
          };
        } finally {
          frame.remove();
        }
      } finally {
        deadline.dispose();
      }
    },
  };
}
