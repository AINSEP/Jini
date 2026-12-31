import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CapturePageScreenshot } from '@jini-ai/core/contracts/site/agentic-dom';
import { createBrowserCapture, createBrowserCaptureScreenshot } from '../index.js';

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

it('uses the same approved SVG and font bytes in board and raster documents', async () => {
  const { offlineScreenDocument } = await import('../../../board/ScreenFrame.js');
  const body = '<style>@font-face{font-family:Example;src:url("local.woff2")}</style><img src="mark.svg"><svg><image href="mark.svg"/></svg>';
  const assets = new Map([
    ['mark.svg', { mime: 'image/svg+xml', bytes: new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"/>') }],
    ['local.woff2', { mime: 'font/woff2', bytes: Uint8Array.of(119, 79, 70, 50) }],
  ] as const);
  const append = frameHarness();
  rasterize.mockResolvedValue(fakeCanvas({ width: 200, height: 100 }));
  await createBrowserCapture({ document })({ source: { ...source(), html: body, assets } });
  const frame = append.mock.calls[0]![0] as HTMLIFrameElement;
  for (const html of [frame.srcdoc, offlineScreenDocument({ body, viewportWidth: 200, assets })]) {
    expect.soft(html.match(/data:image\/svg\+xml;base64,/g)).toHaveLength(2);
    expect.soft(html).toContain('data:font/woff2;base64,d09GMg==');
    expect.soft(html).not.toContain('mark.svg');
    expect.soft(html).not.toContain('local.woff2');
  }
});

it('places only the decoded pixels of an SVG image in a static snapshot', async () => {
  const { snapshotImageSource } = await import('../embedded-images.js');
  const image = document.createElement('img');
  image.src = 'data:image/svg+xml;base64,PHN2Zy8+';
  Object.defineProperties(image, {
    currentSrc: { value: image.src }, complete: { value: true }, naturalWidth: { value: 16 }, naturalHeight: { value: 16 },
  });
  const drawImage = vi.fn();
  const canvas = document.createElement('canvas');
  Object.assign(canvas, { getContext: () => ({ drawImage }), toDataURL: () => 'data:image/png;base64,AA==' });
  const create = vi.spyOn(document, 'createElement').mockReturnValueOnce(canvas);
  try {
    expect(snapshotImageSource(image)).toBe('data:image/png;base64,AA==');
    expect(drawImage).toHaveBeenCalledWith(image, 0, 0);
  } finally { create.mockRestore(); }
});
