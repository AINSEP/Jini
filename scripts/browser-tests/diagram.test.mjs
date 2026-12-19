import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { launchChromium } from './canvas-runtime.mjs';

const provider = new URL('../../packages/provider-plugins/', import.meta.url);
const { build } = createRequire(new URL('package.json', provider))('esbuild');

async function serveFixture(t) {
  const { outputFiles } = await build({
    bundle: true,
    write: false,
    stdin: {
      resolveDir: fileURLToPath(provider),
      contents: [
        "import { createDiagramView } from './src/diagram-dagre/render.ts';",
        "createDiagramView({ element: document.body, spec: { nodes: [{ id: 'a', title: 'A' }], edges: [] } });",
      ].join('\n'),
    },
  });
  const html = '<!doctype html><body><script>' + outputFiles[0].text + '</script>';
  const server = createServer((_request, response) => {
    response.setHeader('Content-Type', 'text/html');
    response.end(html);
  });
  server.listen(0, '127.0.0.1');
  t.after(() => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  await once(server, 'listening');
  return `http://127.0.0.1:${server.address().port}`;
}

const svg = "document.querySelector('.jini-diagram-svg')";
const diagram = "document.querySelector('.jini-diagram-viewport')";
const fit = "document.querySelector('.jini-diagram-fit').click()";

async function placeDiagram(browser, width, height) {
  return browser.eval(`(() => {
    const svg = ${svg};
    Object.assign(svg.style, { display: 'block', width: '${width}px', height: '${height}px' });
    ${fit};
    const viewBox = svg.viewBox.baseVal;
    const screen = svg.getScreenCTM();
    const anchor = new DOMPoint(viewBox.width * 0.32, viewBox.height * 0.58).matrixTransform(screen);
    const bounds = svg.getBoundingClientRect();
    return {
      x: Math.round(anchor.x),
      y: Math.round(anchor.y),
      paintedWidth: viewBox.width * screen.a,
      paintedHeight: viewBox.height * screen.d,
      width: bounds.width,
      height: bounds.height,
    };
  })()`);
}

function assertDistance(actual, expected, label) {
  assert.ok(Math.abs(actual - expected) < 0.1, `${label}: expected ${expected}, received ${actual}`);
}

async function checkZoom(browser, { x, y }) {
  const before = await browser.eval(`(() => {
    const screen = ${diagram}.getScreenCTM();
    const local = new DOMPoint(${x}, ${y}).matrixTransform(screen.inverse());
    return { x: local.x, y: local.y, scale: screen.a };
  })()`);
  await browser.mouse({ type: 'mouseWheel', x, y, deltaX: 0, deltaY: -120 });
  const after = await browser.waitFor(`(() => {
    const screen = ${diagram}.getScreenCTM();
    // Wheel delivery is asynchronous. Wait for the diagram to handle the event.
    if (screen.a <= ${before.scale}) return false;
    const anchor = new DOMPoint(${before.x}, ${before.y}).matrixTransform(screen);
    return { x: anchor.x, y: anchor.y };
  })()`);
  assertDistance(after.x, x, 'Anchored pointer x');
  assertDistance(after.y, y, 'Anchored pointer y');
}

async function checkPan(browser, { x, y }) {
  const before = await browser.eval(`(() => {
    const { e, f } = ${diagram}.getScreenCTM();
    return { x: e, y: f };
  })()`);
  const dx = 58;
  const dy = 34;
  await browser.mouse({ type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 });
  await browser.mouse({ type: 'mouseMoved', x: x + dx, y: y + dy, button: 'left', buttons: 1 });
  await browser.mouse({ type: 'mouseReleased', x: x + dx, y: y + dy, button: 'left', buttons: 0, clickCount: 1 });
  const after = await browser.eval(`(() => {
    const { e, f } = ${diagram}.getScreenCTM();
    return { x: e, y: f };
  })()`);
  assertDistance(after.x - before.x, dx, 'Horizontal drag distance in CSS pixels');
  assertDistance(after.y - before.y, dy, 'Vertical drag distance in CSS pixels');
}

test('Diagram pointer interaction accounts for SVG letterboxing in Chromium', { timeout: 30_000 }, async (t) => {
  const browser = await launchChromium(t);
  await browser.open(await serveFixture(t));
  await browser.waitFor(`Boolean(${svg})`);
  for (const { name, width, height } of [
    { name: 'wide', width: 760, height: 160 },
    { name: 'tall', width: 240, height: 620 },
  ]) {
    await t.test(`anchors zoom in a ${name} viewport`, async () => {
      const geometry = await placeDiagram(browser, width, height);
      // Verify that this fixture really produces an inset on the intended axis.
      const inset = name === 'wide' ? geometry.width - geometry.paintedWidth : geometry.height - geometry.paintedHeight;
      assert.ok(inset > 100, 'The SVG must have a visibly letterboxed viewBox');
      await checkZoom(browser, geometry);
    });
    await t.test(`follows drag distance in a ${name} viewport`, async () => {
      await checkPan(browser, await placeDiagram(browser, width, height));
    });
  }
});
