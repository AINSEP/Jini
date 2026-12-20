import { diagnosticLabel, rejectInput } from '../../commands/input.js';
import type { CanvasMeasurement } from '../../contracts.js';
import { maxMeasureHandles, maxMeasuredStyleLength, measuredProperties, type CanvasMeasurePort } from '../../ports.js';
import { offlineTimeout, withOfflineDocument, type BrowserMeasureEnvironment } from './offline.js';

function measureElement(view: Window, element: Element, handle: string): CanvasMeasurement {
  const rect = element.getBoundingClientRect();
  const computed = view.getComputedStyle(element);
  const styles: Record<string, string> = {};
  for (const property of measuredProperties) {
    const value = computed.getPropertyValue(property);
    // Large grid tracks or font lists can exceed the readback budget. Omit the whole value.
    if (value && value.length <= maxMeasuredStyleLength) styles[property] = value;
  }
  return {
    handle, styles,
    box: { x: rect.left + view.scrollX, y: rect.top + view.scrollY, width: rect.width, height: rect.height },
  };
}

function requestedElements(doc: Document, screenId: string, handles: ReadonlySet<string>): Map<string, Element> {
  const matches = new Map<string, Element>();
  for (const element of doc.querySelectorAll('[data-agent-element]')) {
    const handle = element.getAttribute('data-agent-element')!;
    // Handles are opaque strings. Compare literal values without interpolating CSS selectors.
    if (!handles.has(handle)) continue;
    if (matches.has(handle)) {
      rejectInput('canvas.handle.duplicate', `Handle ${diagnosticLabel(handle)} occurs twice or more on ${diagnosticLabel(screenId)}.`);
    }
    matches.set(handle, element);
  }
  return matches;
}

function readMeasurements(doc: Document, screenId: string, handles: ReadonlySet<string>): readonly CanvasMeasurement[] {
  const view = doc.defaultView;
  if (!view) throw new Error('The offline frame has no layout viewport.');
  const matches = requestedElements(doc, screenId, handles);
  return Array.from(handles, handle => {
    const element = matches.get(handle);
    if (!element) rejectInput('canvas.handle.missing', `Screen ${diagnosticLabel(screenId)} has no handle ${diagnosticLabel(handle)}.`);
    return measureElement(view, element, handle);
  });
}

/** Measure a batch of handles in one authorized offline viewport. */
export function createBrowserMeasure(environment: BrowserMeasureEnvironment, options: { readonly timeoutMs?: number } = {}): CanvasMeasurePort {
  const timeoutMs = offlineTimeout(options.timeoutMs);
  return {
    async measure({ handles, ...request }, { signal }) {
      signal.throwIfAborted();
      if (handles.length > maxMeasureHandles) {
        rejectInput('canvas.measure.limit', `Select at most 500 handles on ${diagnosticLabel(request.screenId)}.`);
      }
      const selected = new Set(handles);
      // A repeated handle would produce ambiguous result cardinality.
      if (selected.size !== handles.length) rejectInput('canvas.input.field', 'handles must contain distinct identifiers.');
      return withOfflineDocument(environment, request, signal, timeoutMs, doc => readMeasurements(doc, request.screenId, selected));
    },
  };
}
