import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CapturePageScreenshot } from '@jini-ai/core/contracts/site/agentic-dom';
import { createBrowserCapture, createBrowserCaptureScreenshot, createBrowserInspect, createBrowserLayout } from '../index.js';

const { rasterize } = vi.hoisted(() => ({ rasterize: vi.fn() }));
vi.mock('html2canvas-pro', () => ({ default: rasterize }));

const bytes = Uint8Array.of(1, 2, 3);
const html = '<!doctype html><html><head><title>Sample</title></head><body><p>Content</p></body></html>';

function source() {
  return { html, viewport: { width: 200, height: 100 }, assertCurrent: vi.fn(async () => true) };
}

function frameHarness(load?: (doc: Document) => void) {
  const append = document.body.append.bind(document.body);
  return vi.spyOn(document.body, 'append').mockImplementation((...nodes) => {
    append(...nodes);
    const frame = nodes[0] as HTMLIFrameElement;
    const doc = frame.contentDocument!;
    // jsdom supplies the iframe document but does not parse srcdoc into it.
    doc.open();
    doc.write(frame.srcdoc);
    doc.close();
    load?.(doc);
    frame.dispatchEvent(new Event('load'));
  });
}

function fakeCanvas({ width, height, size = bytes.length }: { width: number; height: number; size?: number }) {
  return { width, height, toBlob: (done: BlobCallback) => done({ size, arrayBuffer: async () => bytes.buffer } as Blob) };
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  rasterize.mockReset();
});

describe('browser capture', () => {
  it('captures below the fold without changing the CSS viewport and reports truncation in CSS pixels', async () => {
    const append = frameHarness(doc => Object.defineProperty(doc.documentElement, 'scrollHeight', { value: 650 }));
    rasterize.mockResolvedValue(fakeCanvas({ width: 400, height: 800 }));
    const capture = createBrowserCapture({ document }, { maxDimension: 800 });
    const result = await capture({ source: source(), fullPage: true, scale: 2 });
    const frame = append.mock.calls[0]![0] as HTMLIFrameElement;
    expect(frame.getAttribute('sandbox')).toBe('allow-same-origin');
    expect(frame.srcdoc.indexOf("default-src 'none'")).toBeLessThan(frame.srcdoc.indexOf('<title>'));
    expect(rasterize).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ width: 200, height: 400, windowHeight: 100, scale: 2 }));
    expect(result).toEqual({ bytes, mime: 'image/png', width: 400, height: 800, geometry: { x: 0, y: 0, width: 200, height: 400, scale: 2, truncated: true } });
    expect(frame.isConnected).toBe(false);
  });

  it('fits the existing screenshot port and clips the exact published handle to the viewport', async () => {
    frameHarness(doc => {
      const node = doc.createElement('p');
      node.setAttribute('data-agent-element', 'visible');
      node.getBoundingClientRect = () => ({ left: 10, top: 80, right: 40, bottom: 150 }) as DOMRect;
      doc.body.append(node);
    });
    rasterize.mockResolvedValue(fakeCanvas({ width: 30, height: 20 }));
    const resolveDocument = vi.fn(async () => source());
    const capture: CapturePageScreenshot = createBrowserCaptureScreenshot({ document, resolveDocument });
    await expect(capture({ handle: 'visible' })).resolves.toEqual({ bytes, mime: 'image/png', width: 30, height: 20 });
    expect(resolveDocument).toHaveBeenCalledWith({ handle: 'visible' }, { signal: expect.anything() });
    expect(rasterize).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ x: 10, y: 80, width: 30, height: 20 }));
  });

  it('rejects duplicate element handles and full-page requests that cannot fit the screenshot port', async () => {
    frameHarness(doc => {
      doc.body.innerHTML = '<p data-agent-element="same"></p><div data-agent-element="same"></div>';
      Object.defineProperty(doc.documentElement, 'scrollHeight', { value: 500 });
    });
    const capture = createBrowserCaptureScreenshot({ document, resolveDocument: async () => source() }, { maxDimension: 200 });
    await expect(capture({ handle: 'same' })).rejects.toThrow('one element');
    await expect(capture({ fullPage: true })).rejects.toThrow('dimension budget');
    expect(rasterize).not.toHaveBeenCalled();
    expect(document.querySelector('iframe')).toBeNull();
  });

  it('removes app-relative assets from the rasterizer input and computed clone styles', async () => {
    frameHarness(doc => {
      doc.body.innerHTML = '<img src="/asset.png"><img src="data:image/png;base64,AA=="><div style="background-image:url(/asset.png)"></div>';
    });
    rasterize.mockImplementation(async (node, options) => {
      const doc = (node as HTMLElement).ownerDocument;
      options.onclone(doc);
      const images = [...doc.querySelectorAll('img')].map(img => img.getAttribute('src'));
      expect(images).toEqual([null, 'data:image/png;base64,AA==']);
      expect(doc.querySelector('div')!.style.backgroundImage).toBe('none');
      return fakeCanvas({ width: 200, height: 100 });
    });
    await createBrowserCapture({ document })({ source: source() });
  });

  it('refuses active content before mounting a raster clone', async () => {
    frameHarness(doc => { doc.body.append(doc.createElement('script')); });
    await expect(createBrowserCapture({ document })({ source: source() })).rejects.toThrow('script-free');
    expect(rasterize).not.toHaveBeenCalled();
    expect(document.querySelector('iframe')).toBeNull();
  });

  it('does not return a screenshot that became stale while rasterizing', async () => {
    frameHarness();
    const pinned = source();
    rasterize.mockImplementation(async () => {
      pinned.assertCurrent.mockResolvedValue(false);
      return fakeCanvas({ width: 200, height: 100 });
    });
    await expect(createBrowserCapture({ document })({ source: pinned })).rejects.toThrow('changed');
    expect(document.querySelector('iframe')).toBeNull();
  });

  it('rejects a PNG above the byte cap before reading it', async () => {
    frameHarness();
    const arrayBuffer = vi.fn();
    rasterize.mockResolvedValue({ width: 200, height: 100, toBlob: (done: BlobCallback) => done({ size: 10, arrayBuffer } as unknown as Blob) });
    await expect(createBrowserCapture({ document }, { maxBytes: 8 })({ source: source() })).rejects.toThrow('byte');
    expect(arrayBuffer).not.toHaveBeenCalled();
    expect(document.querySelector('iframe')).toBeNull();
  });

  it('cleans up the frame when a raster operation is cancelled', async () => {
    frameHarness();
    const cancellation = new AbortController();
    rasterize.mockImplementation(async () => {
      cancellation.abort();
      return new Promise(() => {});
    });
    await expect(createBrowserCapture({ document })({ source: source() }, { signal: cancellation.signal })).rejects.toMatchObject({ name: 'AbortError' });
    expect(document.querySelector('iframe')).toBeNull();
  });

  it('times out and cleans up when the document fonts never settle', async () => {
    vi.useFakeTimers();
    frameHarness(doc => Object.defineProperty(doc, 'fonts', { value: { ready: new Promise(() => {}) } }));
    const run = createBrowserCapture({ document }, { timeoutMs: 100 })({ source: source() });
    const result = expect(run).rejects.toThrow('too long');
    await vi.advanceTimersByTimeAsync(100);
    await result;
    expect(rasterize).not.toHaveBeenCalled();
    expect(document.querySelector('iframe')).toBeNull();
  });
});

describe('browser inspect', () => {
  function target(doc: Document, rect = { left: 12, top: 20, width: 120, height: 40 }): void {
    const node = doc.createElement('div');
    node.setAttribute('data-agent-element', 'target');
    node.setAttribute('style', 'padding-top: 4px; margin-left: 8px');
    node.getBoundingClientRect = () => rect as DOMRect;
    doc.body.append(node);
  }

  it('measures the unique handled element in the offline frame and reports only allowed styles', async () => {
    frameHarness(doc => target(doc));
    const resolveSource = vi.fn(async () => source());
    const inspect = createBrowserInspect({ document, resolveSource }, { styleProperties: ['padding-top', 'margin-left'] });
    await expect(inspect.computed({ screenId: 'start', handle: 'target' })).resolves.toEqual({
      box: { x: 12, y: 20, width: 120, height: 40 },
      styles: { 'padding-top': '4px', 'margin-left': '8px' },
    });
    expect(resolveSource).toHaveBeenCalledWith({ screenId: 'start' }, { signal: expect.anything() });
    expect(document.querySelector('iframe')).toBeNull();
  });

  it('refuses ambiguous handles and removes the frame', async () => {
    frameHarness(doc => { doc.body.innerHTML = '<div data-agent-element="same"></div><div data-agent-element="same"></div>'; });
    const inspect = createBrowserInspect({ document, resolveSource: async () => source() });
    await expect(inspect.computed({ screenId: 'start', handle: 'same' })).rejects.toThrow('Details: canvas.inspect.handle-count');
    expect(document.querySelector('iframe')).toBeNull();
  });

  it('rejects a stale revision and an unusable viewport before mounting', async () => {
    frameHarness();
    const pinned = source();
    pinned.assertCurrent.mockResolvedValue(false);
    await expect(createBrowserInspect({ document, resolveSource: async () => pinned }).computed({ screenId: 'start', handle: 'target' }))
      .rejects.toThrow('Details: canvas.inspect.stale');
    const narrow = { ...source(), viewport: { width: 0, height: 100 } };
    await expect(createBrowserInspect({ document, resolveSource: async () => narrow }).computed({ screenId: 'start', handle: 'target' }))
      .rejects.toThrow('Details: canvas.inspect.viewport');
    expect(document.querySelector('iframe')).toBeNull();
  });

  it('validates its own budget and handle for direct adapter callers', async () => {
    expect(() => createBrowserInspect({ document, resolveSource: async () => source() }, { timeoutMs: 0 }))
      .toThrow('Details: canvas.inspect.timeout');
    expect(() => createBrowserInspect({ document, resolveSource: async () => source() }, { styleProperties: [] }))
      .toThrow('Details: canvas.inspect.style-properties');
    await expect(createBrowserInspect({ document, resolveSource: async () => source() }).computed({ screenId: 'start', handle: '' }))
      .rejects.toThrow('Details: canvas.inspect.handle');
  });
});

describe('browser layout', () => {
  function target(doc: Document, handle: string, rect = { left: 12, top: 20, width: 120, height: 40 }): void {
    const node = doc.createElement('div');
    node.setAttribute('data-agent-element', handle);
    node.getBoundingClientRect = () => rect as DOMRect;
    doc.body.append(node);
  }

  it('measures every requested handle in the offline frame and removes it', async () => {
    frameHarness(doc => { target(doc, 'a'); target(doc, 'b', { left: 1, top: 2, width: 3, height: 4 }); });
    const resolveSource = vi.fn(async () => source());
    const layout = createBrowserLayout({ document, resolveSource });
    await expect(layout.measure({ screenId: 'start', handles: ['a', 'b'] })).resolves.toEqual([
      { handle: 'a', box: { x: 12, y: 20, width: 120, height: 40 } },
      { handle: 'b', box: { x: 1, y: 2, width: 3, height: 4 } },
    ]);
    expect(resolveSource).toHaveBeenCalledWith({ screenId: 'start' }, { signal: expect.anything() });
    expect(document.querySelector('iframe')).toBeNull();
  });

  it('measures without a revision fence when the source supplies none', async () => {
    frameHarness(doc => target(doc, 'a'));
    const layout = createBrowserLayout({ document, resolveSource: async () => ({ html, viewport: { width: 200, height: 100 } }) });
    await expect(layout.measure({ screenId: 'start', handles: ['a'] })).resolves.toHaveLength(1);
  });

  it('refuses ambiguous handles, duplicates, empty lists and over-limit requests', async () => {
    frameHarness(doc => { doc.body.innerHTML = '<div data-agent-element="same"></div><div data-agent-element="same"></div>'; });
    const layout = createBrowserLayout({ document, resolveSource: async () => source() });
    await expect(layout.measure({ screenId: 'start', handles: ['same'] })).rejects.toThrow('Details: canvas.layout.handle-count');
    await expect(layout.measure({ screenId: 'start', handles: ['a', 'a'] })).rejects.toThrow('Details: canvas.layout.duplicate-handle');
    await expect(layout.measure({ screenId: 'start', handles: [] })).rejects.toThrow('Details: canvas.layout.handles');
    await expect(layout.measure({ screenId: 'start', handles: [''] })).rejects.toThrow('Details: canvas.layout.handle');
    await expect(createBrowserLayout({ document, resolveSource: async () => source() }, { maxHandles: 1 })
      .measure({ screenId: 'start', handles: ['a', 'b'] })).rejects.toThrow('Details: canvas.layout.handles');
  });

  it('rejects a stale revision and an unusable viewport before mounting', async () => {
    frameHarness();
    const pinned = source();
    pinned.assertCurrent.mockResolvedValue(false);
    await expect(createBrowserLayout({ document, resolveSource: async () => pinned }).measure({ screenId: 'start', handles: ['a'] }))
      .rejects.toThrow('Details: canvas.layout.stale');
    const narrow = { ...source(), viewport: { width: 0, height: 100 } };
    await expect(createBrowserLayout({ document, resolveSource: async () => narrow }).measure({ screenId: 'start', handles: ['a'] }))
      .rejects.toThrow('Details: canvas.layout.viewport');
    expect(document.querySelector('iframe')).toBeNull();
  });

  it('validates its own budget for direct adapter callers', () => {
    expect(() => createBrowserLayout({ document, resolveSource: async () => source() }, { timeoutMs: 0 })).toThrow('Details: canvas.layout.timeout');
    expect(() => createBrowserLayout({ document, resolveSource: async () => source() }, { maxHandles: 0 })).toThrow('Details: canvas.layout.handles');
    expect(() => createBrowserLayout({ document, resolveSource: async () => source() }, { timeoutMs: 20_000, maxHandles: 1_000 })).not.toThrow();
  });

  it('times out with its own message and cleans up when the document never settles', async () => {
    vi.useFakeTimers();
    frameHarness(doc => Object.defineProperty(doc, 'fonts', { value: { ready: new Promise(() => {}) } }));
    const run = createBrowserLayout({ document, resolveSource: async () => source() }, { timeoutMs: 100 })
      .measure({ screenId: 'start', handles: ['a'] });
    const result = expect(run).rejects.toThrow('Details: canvas.layout.timeout');
    await vi.advanceTimersByTimeAsync(100);
    await result;
    expect(document.querySelector('iframe')).toBeNull();
  });
});
