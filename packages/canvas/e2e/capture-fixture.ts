import { createBrowserCapture } from '@jini-ai/canvas/adapters/browser-capture';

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
