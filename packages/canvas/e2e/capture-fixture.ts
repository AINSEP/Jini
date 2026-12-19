import { createBrowserCapture, createBrowserCaptureSvg } from '@jini-ai/canvas/adapters/browser-capture';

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

async function renderSvg(bytes: Uint8Array) {
  // A data URL lets Chromium read back pixels painted by the SVG's foreignObject.
  const image = new Image();
  image.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(new TextDecoder().decode(bytes));
  await image.decode();
  const canvas = new OffscreenCanvas(image.naturalWidth, image.naturalHeight);
  const context = canvas.getContext('2d')!;
  context.drawImage(image, 0, 0);
  return {
    width: canvas.width, height: canvas.height,
    aboveFoldPixel: [...context.getImageData(40, 50, 1, 1).data],
    belowFoldPixel: [...context.getImageData(40, 275, 1, 1).data],
  };
}

export async function captureSample(): Promise<{
  width: number;
  height: number;
  geometry: Awaited<ReturnType<ReturnType<typeof createBrowserCapture>>>['geometry'];
  belowFoldPixel: readonly number[];
  signature: string;
  svg: Awaited<ReturnType<typeof renderSvg>>;
}> {
  const capture = createBrowserCapture({ document });
  const source = { html, viewport: { width: 200, height: 100 }, assertCurrent: () => true };
  const { bytes, width, height, geometry } = await capture({ source, fullPage: true, scale: 2 });
  const svg = await createBrowserCaptureSvg({ document })({ source, fullPage: true });
  return {
    width, height, geometry, belowFoldPixel: await belowFoldPixel(bytes), signature: bytes.subarray(0, 8).join(','),
    svg: await renderSvg(svg.bytes),
  };
}
