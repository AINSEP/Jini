import type { CanvasSnapshot } from '@jini-ai/canvas';
import { createBrowserCapture, createBrowserLint, createBrowserMeasure, createBrowserSvg } from '@jini-ai/canvas/adapters/browser-capture';

const html = `<!doctype html><style>
  html { scrollbar-width: none } body { margin: 0 }
  header { height: 100px; background: #0000ff } main { height: 500px; background: #ff0000 }
</style><header>Above the fold</header><main>Below the fold</main>`;

async function belowFoldPixel(bytes: Uint8Array): Promise<readonly number[]> {
  const bitmap = await createImageBitmap(new Blob([Uint8Array.from(bytes)], { type: 'image/png' }));
  try {
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const context = canvas.getContext('2d')!;
    context.drawImage(bitmap, 0, 0);
    // The painted marker is 275 CSS px down the page, well past the 100 CSS px viewport.
    return [...context.getImageData(40, 550, 1, 1).data];
  } finally { bitmap.close(); }
}

export async function captureSample(): Promise<{
  width: number;
  height: number;
  geometry: Awaited<ReturnType<ReturnType<typeof createBrowserCapture>>>['geometry'];
  belowFoldPixel: readonly number[];
  signature: string;
}> {
  const capture = createBrowserCapture({ document });
  const source = { html, viewport: { width: 200, height: 100 }, assertCurrent: () => true };
  const { bytes, width, height, geometry } = await capture({ source, fullPage: true, scale: 2 });
  return { width, height, geometry, belowFoldPixel: await belowFoldPixel(bytes), signature: bytes.subarray(0, 8).join(',') };
}

export async function measureSample(assetUrl: string, scenario: 'normal' | 'swapped' | 'timeout') {
  const screenId = 'start';
  const principal = { id: 'owner' };
  const board: CanvasSnapshot = {
    id: 'board', revision: 3, screens: [], hotspots: [], components: [], instances: [], tokens: [], items: [], drawing: [],
  };
  const handle = 'below["fold"]';
  const sourceHtml = `<style>
    @font-face { font-family: OfflineFixture; src: local("DejaVu Sans"), local("Arial") }
    :root { --measure-width: 80px } body { margin: 0 }
    main { margin-top: 320px; width: var(--measure-width); height: 22px; font-family: OfflineFixture }
  </style><main data-agent-element='below["fold"]'>Below the fold</main><img data-agent-element="image" src="${assetUrl}">`;
  const frames = () => Array.from(document.querySelectorAll<HTMLIFrameElement>('iframe[sandbox="allow-same-origin"]'));
  let peakFrames = 0;
  let loadedFont = false;
  const port = createBrowserMeasure({ document, resolveDocument: async () => ({
    boardId: scenario === 'swapped' ? 'different-board' : board.id, screenId, principalId: principal.id,
    revision: board.revision, html: sourceHtml, viewport: { width: 200, height: 100 },
    assertCurrent: () => {
      const current = frames();
      peakFrames = Math.max(peakFrames, current.length);
      const fonts = current[0]?.contentDocument?.fonts;
      loadedFont ||= Boolean(fonts && Array.from(fonts).some(font => font.family === 'OfflineFixture' && font.status === 'loaded'));
      // Stall while the frame is attached so the timeout assertion verifies cleanup.
      return scenario === 'timeout' && current.length ? new Promise<boolean>(() => {}) : true;
    },
  }) }, { timeoutMs: scenario === 'timeout' ? 1000 : 15_000 });
  let result;
  try {
    const rows = await port.measure({ board, principal, screenId, handles: [handle, 'image'] }, { signal: new AbortController().signal });
    result = { rows: rows.map(row => ({ handle: row.handle, box: row.box, font: row.styles['font-family'] })) };
  } catch (error) {
    result = { error: (error as Error).message };
  }
  return { ...result, loadedFont, peakFrames, framesRemaining: frames().length };
}

export async function measureGridTracks(html: string): Promise<number[]> {
  const frame = document.createElement('iframe');
  // Measure the fixture as an isolated document and keep its scripts disabled.
  frame.sandbox.add('allow-same-origin');
  const loaded = new Promise<void>(resolve => frame.addEventListener('load', () => resolve(), { once: true }));
  frame.srcdoc = html;
  document.body.append(frame);
  try {
    await loaded;
    return [...frame.contentDocument!.querySelectorAll('main > div')].map(node => node.getBoundingClientRect().width);
  } finally {
    frame.remove();
  }
}

export async function contrastSample() {
  const screenId = 'start';
  const principal = { id: 'owner' };
  const board: CanvasSnapshot = {
    id: 'board', revision: 3, screens: [], hotspots: [], components: [], instances: [], tokens: [], items: [], drawing: [],
  };
  const source = `<style>
    html { background: white; color: black }
    section p { background: rgba(255, 0, 0, .5) }
  </style>
  <section style="background:black" data-agent-element="wrapper"><p data-agent-element="dark">Dark</p></section>
  <section style="background:white"><p data-agent-element="light">Light</p></section>
  <p style="background:linear-gradient(black,white)" data-agent-element="gradient">Gradient</p>
  <p style="visibility:hidden" data-agent-element="hidden">Hidden</p>
  <div style="opacity:0"><p data-agent-element="transparent">Transparent</p></div>
  ${Array.from({ length: 94 }, (_, i) => `<p data-agent-element="text-${i}">Text</p>`).join('')}`;
  const frames = () => document.querySelectorAll('iframe[sandbox="allow-same-origin"]');
  let opened = 0;
  const observer = new MutationObserver(records => {
    for (const record of records) {
      opened += Array.from(record.addedNodes).filter(node => node instanceof HTMLIFrameElement).length;
    }
  });
  observer.observe(document.body, { childList: true });
  try {
    const lint = createBrowserLint({ document, resolveDocument: async () => ({
      boardId: board.id, screenId, principalId: principal.id, revision: board.revision,
      html: source, viewport: { width: 200, height: 100 }, assertCurrent: () => true,
    }) });
    const result = await lint.check({ board, principal, screenId }, { signal: new AbortController().signal });
    return { ...result, opened, framesRemaining: frames().length };
  } finally {
    observer.disconnect();
  }
}

function edgeSamples(doc: Document, elements: Element[]) {
  return elements.map(element => {
    const text = doc.createRange();
    text.selectNodeContents(element);
    return {
      label: element.textContent,
      fill: doc.defaultView!.getComputedStyle(element).backgroundColor,
      rect: element.getBoundingClientRect().toJSON(),
      textRect: text.getBoundingClientRect().toJSON(),
    };
  });
}

async function readSvgDownload(bytes: Uint8Array) {
  const blob = new Blob([Uint8Array.from(bytes)], { type: 'image/svg+xml' });
  const url = URL.createObjectURL(blob);
  const frame = document.createElement('iframe');
  frame.style.cssText = 'width:200px;height:100px;border:0;position:fixed;left:-30000px';
  try {
    await new Promise<void>(resolve => {
      frame.onload = () => resolve();
      frame.src = url;
      document.body.append(frame);
    });
    const doc = frame.contentDocument!;
    const svg = doc.documentElement;
    const foreign = svg.firstElementChild!;
    const xhtml = foreign.firstElementChild!;
    return {
      namespaces: [svg.namespaceURI, foreign.namespaceURI, xhtml.namespaceURI],
      size: [svg.getAttribute('width'), svg.getAttribute('height')],
      samples: edgeSamples(doc, Array.from(xhtml.querySelectorAll('b'))),
      embeddedImageWidth: xhtml.querySelector('img')?.naturalWidth,
      serialized: await blob.text(),
    };
  } finally {
    frame.remove();
    URL.revokeObjectURL(url);
  }
}

export async function svgSample(assetUrl: string, scenario: 'static' | 'active' | 'forged' | 'escaped' | 'clipped') {
  const board: CanvasSnapshot = {
    id: 'board', revision: 3, screens: [], hotspots: [], components: [], instances: [], tokens: [], items: [], drawing: [],
  };
  const viewport = { width: 200, height: 100 };
  const principal = { id: 'owner' };
  const screenId = 'start';
  const base = `<!doctype html><style>
    html { background: white } body { margin: 0 }
    b { position: absolute; font: 12px monospace; width: 72px; height: 20px; }
    b:first-of-type { top: 0; left: 0; background: #f00; }
    b:last-of-type { right: 0; bottom: 0; background: #00f; color: white; }
  </style><!--secret-comment--><b title="secret-attribute" onclick="fetch('${assetUrl}')">A &amp; B</b>
  <b>Bottom</b>`;
  const pixel = document.createElement('canvas');
  pixel.width = pixel.height = 1;
  pixel.getContext('2d')!.fillRect(0, 0, 1, 1);
  const additions = {
    static: `<img src="${pixel.toDataURL('image/png')}">`,
    active: '<script>throw new Error("blocked")</script>',
    forged: '<img src="data:image/png;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7" width="1" height="1">',
    escaped: `<style>b:first-of-type { background-image: u\\72l("${assetUrl}") }</style>`,
    clipped: '<style>b:first-of-type { left: -1px }</style>',
  };
  // Read the real source layout while its pinned offline frame is still mounted.
  let expected: ReturnType<typeof edgeSamples> = [];
  const renderSvg = createBrowserSvg({ document, resolveDocument: async () => ({
    boardId: board.id, principalId: principal.id, screenId, revision: board.revision, viewport,
    html: base + additions[scenario],
    assertCurrent: () => {
      const doc = document.querySelector<HTMLIFrameElement>('iframe[sandbox="allow-same-origin"]')?.contentDocument;
      if (doc) expected = edgeSamples(doc, Array.from(doc.querySelectorAll('b')));
      return true;
    },
  }) });
  try {
    const { bytes, mime } = await renderSvg({ board, principal, screenId }, { signal: new AbortController().signal });
    return { ...await readSvgDownload(bytes), mime, expected };
  } catch (error) {
    return { error: (error as Error).message };
  }
}

export async function measureConstraintResize(html: string) {
  const board: CanvasSnapshot = {
    id: 'constraints', revision: 2, screens: [], hotspots: [], components: [], instances: [], tokens: [], items: [], drawing: [],
  };
  const screenId = 'screen';
  const principal = { id: 'owner' };
  const handles = ['scale', 'center'];
  return Promise.all([400, 800].map(async width => {
    const port = createBrowserMeasure({ document, resolveDocument: async () => ({
      boardId: board.id, screenId, principalId: principal.id, revision: board.revision,
      html, viewport: { width, height: 200 }, assertCurrent: () => true,
    }) });
    const rows = await port.measure({ board, principal, screenId, handles }, { signal: new AbortController().signal });
    return rows.map(({ box }) => ({ x: box.x, width: box.width }));
  }));
}

export async function auditSample(assetUrl: string) {
  const { createAxeAudit } = await import('@jini-ai/canvas/adapters/axe');
  const screenId = 'start';
  const principal = { id: 'owner' };
  const board: CanvasSnapshot = {
    id: 'board', revision: 3, screens: [], hotspots: [], components: [], instances: [], tokens: [], items: [], drawing: [],
  };
  const frames = () => document.querySelectorAll('iframe[sandbox="allow-same-origin"]');
  let peakFrames = 0;
  let scriptCount = -1;
  const engine = createAxeAudit();
  const lint = createBrowserLint({ document, resolveDocument: async () => ({
    boardId: board.id, screenId, principalId: principal.id, revision: board.revision,
    html: `<!doctype html><html lang="en"><head><title>Audit fixture</title></head><body><main>
      <button data-agent-element='a["first"]' title=""></button><button></button><button>Named</button>
      <img alt="" src="${assetUrl}">
    </main></body></html>`,
    viewport: { width: 200, height: 100 }, assertCurrent: () => true,
  }) }, { audit: { async run(request) {
    peakFrames = frames().length;
    const result = await engine.run(request);
    scriptCount = request.document.scripts.length;
    return result;
  } } });
  const result = await lint.check({ board, principal, screenId }, { signal: new AbortController().signal });
  return { ...result, peakFrames, scriptCount, framesRemaining: frames().length };
}
