import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { createToolRegistry } from '@jini-ai/core';
import { pollUntil } from './canvas-devtools.mjs';
import { launchChromium, runElectron, serveCanvasFixture } from './canvas-runtime.mjs';
import { click, drag, selectTool, visibleCard } from './canvas-gestures.mjs';

// Run against the built Canvas entries. Set CANVAS_CHROMIUM_BIN when Chromium is not on PATH.
const timeout = 90_000;
const geometry = { x: 0, y: 0, width: 200, height: 600, scale: 2, truncated: false };

async function checkComponent(browser) {
  const { createDesignCanvas, createCanvasHtmlPort } = await import('../../packages/canvas/dist/index.js');
  const { createSourceAnalysis } = await import('../../packages/canvas/dist/adapters/parse5/index.js');
  const { createMemoryCanvasStore } = await import('../../packages/canvas/dist/test-support/memory-store.js');
  const { createToolExecutor } = await import('../../packages/daemon/dist/index.js');
  const { scanHtmlRegions } = await import('../../packages/vibecoding/dist/html/node/index.js');
  const boardId = 'component-preview';
  const screenId = 'demo';
  const handle = 'card';
  const seed = { id: boardId, revision: 0, items: [], drawing: [], components: [], instances: [], hotspots: [], tokens: [],
    screens: [{ id: screenId, html: '<section data-agent-element="card">Seed</section>', x: 0, y: 0, width: 320, height: 480, viewportWidth: 320 }] };
  const store = createMemoryCanvasStore({ boards: [seed] });
  const principal = { id: 'owner', kind: 'user', roles: [] };
  const canvas = createDesignCanvas({ store, principal, policy: { authorize: () => 'allow' },
    html: createCanvasHtmlPort({ scan: scanHtmlRegions, analyze: createSourceAnalysis() }) });
  const registry = createToolRegistry({});
  canvas.register({ registry });
  const executor = createToolExecutor({ registry }, { delegate: {} });
  const turn = { boardId, principal, run: { id: 'component-preview' } };
  const execute = (toolId, expectedRevision, body) => executor.execute({
    ...turn, toolId, input: { boardId, screenId, handle, expectedRevision, ...body },
  });

  assert.deepEqual((await execute('design.component.create', 0, {
    componentId: 'card', text: 'Card', html: '<b data-prop="title">Default</b><span data-prop="badge">Badge</span>',
    properties: { title: 'text', badge: 'boolean' }, props: { title: '<em>literal</em>', badge: false },
  })).output, { revision: 1 });
  const inspect = async () => browser.eval('window.canvasSmoke.componentPreview(' +
    JSON.stringify((await store.read({ boardId })).screens[0].html) + ')');
  assert.deepEqual(await inspect(), { display: 'none', title: '<em>literal</em>', elements: 0 });
  assert.deepEqual((await execute('design.component.resetProps', 1, { names: ['badge'] })).output, { revision: 2 });
  await canvas.finishTurn({ ...turn, status: 'completed' });
  assert.deepEqual(await inspect(), { display: 'inline', title: '<em>literal</em>', elements: 0 });
}

async function checkScreenTools(browser) {
  const { createDesignCanvas, createCanvasHtmlPort } = await import('../../packages/canvas/dist/index.js');
  const { createSourceAnalysis } = await import('../../packages/canvas/dist/adapters/parse5/index.js');
  const { createMemoryCanvasStore } = await import('../../packages/canvas/dist/test-support/memory-store.js');
  const { createToolExecutor } = await import('../../packages/daemon/dist/index.js');
  const { scanHtmlRegions } = await import('../../packages/vibecoding/dist/html/node/index.js');
  const boardId = 'screen-tools';
  const principal = { id: 'owner', kind: 'user', roles: [] };
  const turn = { boardId, principal, run: { id: 'screen-tools' } };
  const store = createMemoryCanvasStore({ boards: [{
    id: boardId, revision: 0, screens: [], items: [], drawing: [], components: [], instances: [], hotspots: [], tokens: [],
  }] });
  const ids = ['phone', 'phone-copy', 'variation-a', 'variation-b'].values();
  const canvas = createDesignCanvas({ store, principal, policy: { authorize: () => 'allow' },
    html: createCanvasHtmlPort({ scan: scanHtmlRegions, analyze: createSourceAnalysis() }),
  }, { designCommands: { ids: { newId: () => ids.next().value }, authorize: async () => turn } });
  const registry = createToolRegistry({});
  canvas.register({ registry });
  const executor = createToolExecutor({ registry }, { delegate: { onConfirm: () => 'confirm' } });
  const execute = (toolId, expectedRevision, fields, run = turn.run) => executor.execute({
    ...turn, run, toolId, input: { boardId, expectedRevision, ...fields },
  });

  const html = '<h1 data-agent-element="title">Schedule</h1>';
  const css = 'h1 { color: red }';
  assert.deepEqual((await execute('design.screen.create', 0, {
    title: 'Schedule', frame: 'phone', viewportWidth: 320, html, css,
  })).output, { revision: 1, screenId: 'phone', screenRevision: 0 });
  assert.deepEqual((await execute('design.screen.duplicate', 1, {
    screenId: 'phone', screenRevision: 0, title: 'Schedule variation',
  })).output, { revision: 2, screenId: 'phone-copy', screenRevision: 0 });
  assert.deepEqual((await execute('design.screen.explore', 2, {
    screenId: 'phone', screenRevision: 0, count: 2,
  })).output, { revision: 3, screenIds: ['variation-a', 'variation-b'] });
  assert.deepEqual((await execute('design.screen.patchElement', 3, {
    screenId: 'variation-b', handle: 'title', text: 'Updated schedule',
  })).output, { revision: 4 });
  await canvas.finishTurn({ ...turn, status: 'completed' });

  const saved = JSON.stringify(await store.read({ boardId }));
  const previousLoad = await browser.eval('performance.timeOrigin');
  await browser.eval('window.canvasSmoke.saveScreenToolsBoard(' + saved + '); history.replaceState(null, "", "?screen-tools")');
  await browser.reload();
  const reloaded = 'performance.timeOrigin !== ' + previousLoad + ' && window.canvasSmoke?.cards().length === 4';
  await pollUntil(() => browser.eval(reloaded).catch(error => {
    // Chromium can discard an evaluation while it swaps the renderer for a reload.
    if (/^Runtime\.evaluate: (?:Inspected target navigated or closed|.*context (?:was destroyed|with specified id))/iu.test(error.message)) return false;
    throw error;
  }), 'all four screen cards in the reloaded document');
  assert.deepEqual(await browser.eval('window.canvasSmoke.cards()'), ['phone', 'phone-copy', 'variation-a', 'variation-b']);
  assert.deepEqual(await browser.eval(
    "Array.from(document.querySelectorAll('[data-screen-card^=variation-] p'), heading => heading.textContent)",
  ), ['Schedule', 'Updated schedule']);
  for (const screenId of ['phone', 'phone-copy', 'variation-a', 'variation-b']) {
    const screen = await browser.eval(`window.canvasSmoke.screen(${JSON.stringify(screenId)})`);
    const expectedHtml = screenId === 'variation-b' ? html.replace('Schedule', 'Updated schedule') : html;
    assert.deepEqual({ html: screen.html, css: screen.css, viewportWidth: screen.viewportWidth }, { html: expectedHtml, css, viewportWidth: 320 });
  }

  const removeRun = { id: 'screen-remove' };
  assert.deepEqual((await execute('design.screen.remove', 4, { screenId: 'phone', screenRevision: 0 }, removeRun)).output,
    { revision: 5, screenId: 'phone' });
  await canvas.finishTurn({ ...turn, run: removeRun, status: 'completed' });
  const publish = async () => browser.eval('window.canvasSmoke.publishScreenToolsBoard(' + JSON.stringify(await store.read({ boardId })) + ')');
  await publish();
  await browser.waitFor('window.canvasSmoke.cards().length === 3');
  assert.deepEqual(await browser.eval('window.canvasSmoke.cards()'), ['phone-copy', 'variation-a', 'variation-b']);

  const checkpoint = (await store.checkpoints({ boardId })).find(row => row.after.revision === 5);
  assert.deepEqual((await execute('design.checkpoint.restore', 5, { checkpointId: checkpoint.id }, { id: 'screen-restore' })).output,
    { revision: 6 });
  await publish();
  await browser.waitFor('window.canvasSmoke.cards().length === 4');
  assert.deepEqual(await browser.eval('window.canvasSmoke.cards()'), ['phone', 'phone-copy', 'variation-a', 'variation-b']);
}

async function checkBoard(browser) {
  await browser.waitFor('window.canvasSmoke?.cards().length === 3');
  assert.deepEqual(await browser.eval('window.canvasSmoke.cards()'), ['event-list', 'session-detail', 'session-filters']);
  await browser.waitFor('window.canvasSmoke.hasEditTools()');
  assert.equal(await browser.eval('window.canvasSmoke.hasEditTools()'), true);
  const first = await visibleCard(browser, 'event-list');
  await click(browser, first);
  await browser.waitFor('window.canvasSmoke.selection()[0] === "event-list"');
  const second = await visibleCard(browser, 'session-detail');
  await click(browser, second, { shift: true });
  await browser.waitFor('window.canvasSmoke.selection().length === 2');
  assert.deepEqual(await browser.eval('window.canvasSmoke.selection()'), ['event-list', 'session-detail']);
}

async function persistDrawing(browser) {
  await selectTool(browser, 'freedraw');
  await drag(browser, { x: 740, y: 720 }, { x: 815, y: 744 });
  await browser.waitFor("window.canvasSmoke.savedDrawing().some(row => row.type === 'freedraw')");
  const drawing = await browser.eval("window.canvasSmoke.savedDrawing().find(row => row.type === 'freedraw')");
  assert.ok(drawing.id);
  assert.ok(drawing.points.length >= 5);
  return drawing;
}

test('Chromium edits the real board, replays a persisted stroke, and captures below the fold', { timeout }, async (t) => {
  const url = await serveCanvasFixture(t);
  const browser = await launchChromium(t);
  await browser.open(url);
  await checkBoard(browser);
  await checkComponent(browser);
  const drawing = await persistDrawing(browser);
  const firstLoad = await browser.eval('performance.timeOrigin');
  await browser.reload();
  const id = JSON.stringify(drawing.id);
  await browser.waitFor(`performance.timeOrigin !== ${firstLoad} && window.canvasSmoke?.liveDrawing().some(row => row.id === ${id})`);
  const replayed = await browser.eval(`window.canvasSmoke.liveDrawing().find(row => row.id === ${id})`);
  assert.deepEqual(replayed.points, drawing.points);
  assert.equal(replayed.type, 'freedraw');
  assert.deepEqual(await browser.eval('window.canvasSmoke.savedDrawing()'), [drawing]);

  const capture = await browser.eval('window.canvasSmoke.capture()');
  assert.deepEqual(capture, { width: 400, height: 1200, geometry, belowFoldPixel: [255, 0, 0, 255], signature: '137,80,78,71,13,10,26,10' });
});

async function vectorCard(browser) {
  await browser.waitFor('document.querySelector("[data-vector-card]")?.getBoundingClientRect().width > 0');
  return browser.eval(`(() => {
    const svg = document.querySelector('[data-vector-card]');
    const path = svg.querySelector('path');
    const frame = svg.closest('.excalidraw__embeddable-container__inner') ?? svg;
    const { x, y, width, height } = frame.getBoundingClientRect();
    return { x, y, width, height, geometry: svg.getAttribute('preserveAspectRatio'),
      painted: path.isPointInFill(new DOMPoint(10, 10)),
      hole: !path.isPointInFill(new DOMPoint(50, 50)) };
  })()`);
}

test('Chromium renders vector cards with a hole after a one-axis resize and reload', { timeout }, async t => {
  const url = await serveCanvasFixture(t);
  const browser = await launchChromium(t);
  for (const mode of ['standard', 'overlay']) {
    await browser.open(url + '?vector=' + mode);
    await browser.waitFor('window.canvasSmoke?.zoom() > 0');
    const before = await vectorCard(browser);
    const initial = await browser.eval('window.canvasSmoke.vector()');
    assert.equal(before.geometry, 'none');
    assert.equal(before.painted, true);
    assert.equal(before.hole, true);
    await click(browser, { x: before.x + before.width / 2, y: before.y + before.height / 2 });
    await browser.waitFor('window.canvasSmoke.selection().includes("vector-ring")');
    // Desktop Excalidraw exposes corner handles. Drag the southeast handle horizontally.
    const corner = { x: before.x + before.width + 4, y: before.y + before.height + 4 };
    await drag(browser, corner, { ...corner, x: corner.x + 80 });
    await browser.waitFor(`window.canvasSmoke.vector().width > ${initial.width}`);
    const resized = await browser.eval('window.canvasSmoke.vector()');
    assert.deepEqual(resized, { ...initial, width: resized.width });
    const firstLoad = await browser.eval('performance.timeOrigin');
    await browser.reload();
    await browser.waitFor(`performance.timeOrigin !== ${firstLoad} && window.canvasSmoke?.zoom() > 0`);
    const reloaded = await vectorCard(browser);
    assert.equal(reloaded.painted, true);
    assert.equal(reloaded.hole, true);
    assert.ok(reloaded.width / reloaded.height > before.width / before.height);
    assert.deepEqual(await browser.eval('window.canvasSmoke.vector()'), resized);
    assert.deepEqual(await browser.eval('window.canvasSmoke.savedDrawing()'), []);
  }
});

test('Chromium rulers stay screen-local and let card drags pass through', { timeout }, async t => {
  const url = await serveCanvasFixture(t);
  const browser = await launchChromium(t);
  await browser.open(url + '?rulers');
  await browser.waitFor('document.querySelectorAll("iframe").length === 2');
  assert.equal(await browser.eval('document.querySelectorAll("[data-canvas-guides]").length'), 0);
  await browser.eval('document.querySelector("aside input").click()');
  await browser.waitFor('document.querySelectorAll("[data-canvas-rulers]").length === 2');
  assert.equal(await browser.eval('document.querySelectorAll("[data-canvas-guide]").length'), 0);
  await browser.eval('document.querySelector("aside button").click()');
  await browser.waitFor('Boolean(document.querySelector("aside input[type=number]"))');
  await browser.eval(`(() => {
    const input = document.querySelector('aside input[type=number]');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, '100');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await browser.waitFor('document.querySelector("aside input[type=number]").value === "100"');
  await browser.eval('document.querySelector("aside button[type=submit]").click()');
  await browser.waitFor('Boolean(window.guideInput)');
  const input = await browser.eval('window.guideInput');
  assert.deepEqual(input.guides, [{ id: 'guide-1', axis: 'x', position: 100 }]);

  const { createDesignCanvas } = await import('../../packages/canvas/dist/index.js');
  const { createMemoryCanvasStore } = await import('../../packages/canvas/dist/test-support/memory-store.js');
  const { createToolExecutor } = await import('../../packages/daemon/dist/index.js');
  const screens = await browser.eval('["event-list", "session-detail"].map(id => window.canvasSmoke.screen(id))');
  const seed = { id: input.boardId, revision: input.expectedRevision, screens, items: [], drawing: [],
    components: [], instances: [], hotspots: [], tokens: [] };
  const store = createMemoryCanvasStore({ boards: [seed] });
  const principal = { id: 'owner', kind: 'user', roles: [] };
  const canvas = createDesignCanvas({ store, principal, policy: { authorize: () => 'allow' },
    html: { elements: () => [] } });
  const registry = createToolRegistry({});
  canvas.register({ registry });
  const executor = createToolExecutor({ registry }, { delegate: {} });
  const turn = { boardId: seed.id, principal, run: { id: 'rulers' } };
  const result = await executor.execute({ ...turn, toolId: 'design.screen.setGuides', input });
  await canvas.finishTurn({ ...turn, status: 'completed' });
  assert.deepEqual(result.output, { revision: seed.revision + 1 });
  await browser.eval(`window.finishGuides(${JSON.stringify(await store.read({ boardId: seed.id }))})`);
  await browser.eval('window.canvasSmoke.fit()');
  await browser.waitFor("document.querySelector('[data-canvas-guide]').getBoundingClientRect().left > 200");
  await browser.eval('window.canvasSmoke.changeZoom(2)');
  await browser.waitFor('window.canvasSmoke.zoom() === 2');
  const point = await browser.eval(`(() => {
    const guide = document.querySelector('[data-canvas-guide]');
    const frame = guide.ownerSVGElement.getBoundingClientRect();
    const line = guide.getBoundingClientRect();
    const x = line.left;
    const y = frame.top + frame.height / 2;
    return { x, y, offset: line.left - frame.left, hit: document.elementFromPoint(x, y)?.tagName };
  })()`);
  assert.equal(point.offset, 100);
  assert.equal(point.hit, 'CANVAS', JSON.stringify(point));
  assert.equal(await browser.eval('document.querySelectorAll("[data-canvas-guide]").length'), 1);
  await drag(browser, { x: point.x, y: point.y }, { x: point.x + 30, y: point.y + 20 });
  await browser.waitFor('window.canvasSmoke.screen("event-list").x !== 0');
  assert.deepEqual(await browser.eval('window.canvasSmoke.savedDrawing()'), []);
});

test('Chromium smart guides observe native snapping and preserve one-step undo', { timeout }, async t => {
  const url = await serveCanvasFixture(t);
  const browser = await launchChromium(t);
  await browser.open(url + '?smart-guides');
  await browser.waitFor('window.canvasSmoke?.cards().length === 3 && window.canvasSmoke.zoom() > 0');
  const revision = await browser.eval('window.canvasSmoke.revision()');
  const x = 'window.canvasSmoke.screen("session-detail").x';
  const move = async () => {
    const start = await visibleCard(browser, 'session-detail');
    const zoom = await browser.eval('window.canvasSmoke.zoom()');
    const end = { ...start, x: start.x + 7 * zoom };
    await browser.mouse({ type: 'mouseMoved', ...start });
    await browser.mouse({ type: 'mousePressed', ...start, button: 'left', buttons: 1, clickCount: 1 });
    await browser.mouse({ type: 'mouseMoved', ...end, button: 'left', buttons: 1 });
    const labels = '[...document.querySelectorAll("[data-canvas-drag-gap]")].map(node => node.textContent)';
    await browser.waitFor(`JSON.stringify(${labels}) === '["40","40"]'`);
    assert.deepEqual(await browser.eval(labels), ['40', '40']);
    assert.equal(await browser.eval(`(() => {
      const overlay = document.querySelector('[data-canvas-drag-guides]');
      const box = overlay.querySelector('text').getBoundingClientRect();
      // Temporarily allow hit testing to verify that the label paints above the native canvas.
      overlay.style.pointerEvents = 'auto';
      const aboveScene = overlay.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
      overlay.style.pointerEvents = 'none';
      return aboveScene;
    })()`), true);
    await browser.mouse({ type: 'mouseReleased', ...end, button: 'left', buttons: 0, clickCount: 1 });
    await browser.waitFor(x + ' === 240 && !document.querySelector("[data-canvas-drag-guides]")');
  };
  await move();
  assert.equal(await browser.eval('window.canvasSmoke.revision()'), revision + 1);
  await browser.eval('document.querySelector("[data-testid=button-undo]").click()');
  await browser.waitFor(x + ' === 230');
  assert.equal(await browser.eval('document.querySelector("[data-testid=button-undo]").disabled'), true);
  await move();
  const previousLoad = await browser.eval('performance.timeOrigin');
  await browser.eval('location.reload()');
  await browser.waitFor(`performance.timeOrigin !== ${previousLoad} && window.canvasSmoke?.cards().length === 3`);
  assert.equal(await browser.eval(x), 240);
  assert.deepEqual(await browser.eval('window.canvasSmoke.savedDrawing()'), []);
});

test('Chromium projects created screens and independently edited variations after reload, removal and restore', { timeout }, async (t) => {
  const url = await serveCanvasFixture(t);
  const browser = await launchChromium(t);
  await browser.open(url);
  await browser.waitFor('typeof window.canvasSmoke?.saveScreenToolsBoard === "function"');
  await checkScreenTools(browser);
});

test('Chromium inspection keeps authored details after a stale selection reply', { timeout }, async t => {
  const url = await serveCanvasFixture(t);
  const browser = await launchChromium(t);
  await browser.open(url + '?inspect');
  await browser.waitFor('typeof window.finishStaleInspection === "function"');
  assert.equal(await browser.eval('document.querySelector("[role=status]").textContent'), 'Reading selection');
  await browser.eval('document.querySelector("#root > button").click()');
  await browser.waitFor('document.querySelector("section li:last-child")?.textContent === "detail"');
  assert.equal(await browser.eval('window.finishStaleInspection()'), true);
  const details = await browser.eval('document.querySelector("section").textContent');
  assert.match(details, /page.*detail.*color: var\(--ink\).*color: var\(--missing\) !important/u);
  assert.match(details, /--ink · #123456.*--missing · Unresolved.*--accent.*false.*<detail>.*Measurements unavailable/u);
  assert.doesNotMatch(details, /summary|color: red/u);
  await browser.eval('document.querySelectorAll("#root > button")[1].click()');
  await browser.waitFor('document.querySelector("section").textContent.includes("Formatted rgb")');
  assert.match(await browser.eval('document.querySelector("section").textContent'),
    /Width100 px.*Margin · Right6px.*Border · Top1px.*Padding · Left3px.*Formatted rgb\(18, 52, 86\)/u);
});

test('Chromium measures offscreen handles with fonts in one offline frame and cleans up on timeout', { timeout }, async (t) => {
  let requests = 0;
  const assets = createServer((_request, response) => { requests++; response.writeHead(404).end(); });
  await new Promise(resolve => assets.listen(0, '127.0.0.1', resolve));
  t.after(() => assets.close());
  const asset = JSON.stringify(`http://127.0.0.1:${assets.address().port}/blocked.png`);
  const url = await serveCanvasFixture(t);
  const browser = await launchChromium(t);
  await browser.open(url);
  await browser.waitFor('typeof window.canvasSmoke?.measure === "function"');
  const measure = scenario => browser.eval(`window.canvasSmoke.measure(${asset}, ${JSON.stringify(scenario)})`);
  const normal = await measure('normal');
  assert.deepEqual(normal.rows?.map(row => row.handle), ['below["fold"]', 'image']);
  assert.deepEqual(normal.rows[0].box, { x: 0, y: 320, width: 80, height: 22 });
  assert.equal(normal.rows[0].font, 'OfflineFixture');
  assert.equal(normal.loadedFont, true);
  assert.equal(normal.peakFrames, 1);
  assert.equal(normal.framesRemaining, 0);
  assert.deepEqual(await measure('swapped'), {
    error: 'Screen start no longer matches revision 3. Details: canvas.document.stale',
    loadedFont: false, peakFrames: 0, framesRemaining: 0,
  });
  const timedOut = await measure('timeout');
  assert.equal(timedOut.error, 'Offline rendering exceeded 1000 ms. Details: canvas.document.timeout');
  assert.equal(timedOut.peakFrames, 1);
  assert.equal(timedOut.framesRemaining, 0);
  assert.equal(requests, 0);
});

test('Chromium checks 100 handled nodes for contrast in one offline frame', { timeout }, async (t) => {
  const url = await serveCanvasFixture(t);
  const browser = await launchChromium(t);
  await browser.open(url);
  await browser.waitFor('typeof window.canvasSmoke?.contrast === "function"');
  const { contrast, samples, opened, framesRemaining } = await browser.eval('window.canvasSmoke.contrast()');
  assert.equal(contrast, true);
  assert.equal(opened, 1);
  assert.equal(framesRemaining, 0);
  assert.deepEqual(samples.map(row => row.handle), ['dark', 'light', 'gradient',
    ...Array.from({ length: 94 }, (_, i) => `text-${i}`)]);
  // Black text on 50% red over black and white should use different ancestor layers.
  assert.ok(Math.abs(samples[0].ratio - 1.9101029293) < 1e-8);
  assert.ok(Math.abs(samples[1].ratio - 8.6227198802) < 1e-8);
  assert.deepEqual(samples[2], { handle: 'gradient', ratio: 'unknown' });
  assert.deepEqual(samples[3], { handle: 'text-0', ratio: 21, largeText: false });
});

test('Chromium opens a standalone offline screen snapshot SVG', { timeout }, async (t) => {
  let requests = 0;
  const assets = createServer((_request, response) => { requests++; response.writeHead(404).end(); });
  await new Promise(resolve => assets.listen(0, '127.0.0.1', resolve));
  t.after(() => assets.close());
  const asset = `http://127.0.0.1:${assets.address().port}/blocked.png`;
  const url = await serveCanvasFixture(t);
  const browser = await launchChromium(t);
  await browser.open(url);
  await browser.waitFor('typeof window.canvasSmoke?.svg === "function"');
  const render = (scenario) => browser.eval(`window.canvasSmoke.svg(${JSON.stringify(asset)}, ${JSON.stringify(scenario)})`);
  const output = await render('static');
  assert.equal(output.mime, 'image/svg+xml', output.error);
  const svg = 'http://www.w3.org/2000/svg';
  assert.deepEqual(output.namespaces, [svg, svg, 'http://www.w3.org/1999/xhtml']);
  assert.deepEqual(output.size, ['200', '100']);
  assert.deepEqual(output.samples.map(row => [row.label, row.fill]), [['A & B', 'rgb(255, 0, 0)'], ['Bottom', 'rgb(0, 0, 255)']]);
  assert.deepEqual(output.samples, output.expected);
  assert.equal(output.embeddedImageWidth, 1);
  assert.doesNotMatch(output.serialized, /secret-|onclick|blocked\.png|<style[> ]/u);
  assert.deepEqual(await render('active'), { error: 'Screen start contains blocked active content. Details: canvas.document.unsafe' });
  for (const [scenario, feature] of [['forged', 'an image without bounded embedded PNG or JPEG data'],
    ['escaped', 'background-image'], ['clipped', 'clipping']]) {
    assert.deepEqual(await render(scenario), { error: `Cannot represent ${feature} in offline screen SVG. Use PNG. Details: canvas.export.unsupported` });
  }
  assert.equal(requests, 0);
});

test('Chromium lays out a 300px Canvas grid in three 90px tracks', { timeout }, async (t) => {
  const { createDesignCanvas, createCanvasHtmlPort } = await import('../../packages/canvas/dist/index.js');
  const { createMemoryCanvasStore } = await import('../../packages/canvas/dist/test-support/memory-store.js');
  const { createToolExecutor } = await import('../../packages/daemon/dist/index.js');
  const { scanHtmlRegions } = await import('../../packages/vibecoding/dist/html/node/index.js');
  const boardId = 'grid-preview';
  const html = '<main data-agent-element="grid" style="width:300px"><div>A</div><div>B</div><div>C</div></main>';
  const seed = { id: boardId, revision: 0, items: [], drawing: [], components: [], instances: [], hotspots: [], tokens: [],
    screens: [{ id: 'screen', html, x: 0, y: 0, width: 320, height: 480, viewportWidth: 320 }] };
  const store = createMemoryCanvasStore({ boards: [seed] });
  const principal = { id: 'owner', kind: 'user', roles: [] };
  const canvas = createDesignCanvas({ store, principal, policy: { authorize: () => 'allow' },
    html: createCanvasHtmlPort({ scan: scanHtmlRegions }) });
  const registry = createToolRegistry({});
  canvas.register({ registry });
  const executor = createToolExecutor({ registry }, { delegate: {} });
  const turn = { boardId, principal, run: { id: 'grid-preview' } };
  const result = await executor.execute({ ...turn, toolId: 'design.screen.setLayout',
    input: { boardId, screenId: 'screen', handle: 'grid', expectedRevision: 0, container: { mode: 'grid', columns: 3, gap: 15 } } });
  assert.deepEqual(result.output, { revision: 1 });
  await canvas.finishTurn({ ...turn, status: 'completed' });

  const url = await serveCanvasFixture(t);
  const browser = await launchChromium(t);
  await browser.open(url);
  await browser.waitFor('Boolean(window.canvasSmoke?.measureGridTracks)');
  const saved = (await store.read({ boardId })).screens[0].html;
  assert.deepEqual(await browser.eval(`window.canvasSmoke.measureGridTracks(${JSON.stringify(saved)})`), [90, 90, 90]);
});

test('Chromium resolves scale and center pins as the containing block resizes', { timeout }, async (t) => {
  const { createDesignCanvas, createCanvasHtmlPort } = await import('../../packages/canvas/dist/index.js');
  const { createMemoryCanvasStore } = await import('../../packages/canvas/dist/test-support/memory-store.js');
  const { createToolExecutor } = await import('../../packages/daemon/dist/index.js');
  const { scanHtmlRegions } = await import('../../packages/vibecoding/dist/html/node/index.js');
  const boardId = 'constraints';
  const screenId = 'screen';
  const html = '<style>body{margin:0}</style><main style="position:relative;width:100%;height:200px">' +
    '<div data-agent-element="scale">Scale</div><div data-agent-element="center" style="width:80px">Center</div></main>';
  const store = createMemoryCanvasStore({ boards: [{
    id: boardId, revision: 0, items: [], drawing: [], components: [], instances: [], hotspots: [], tokens: [],
    screens: [{ id: screenId, html, x: 0, y: 0, width: 400, height: 200, viewportWidth: 400 }],
  }] });
  const principal = { id: 'owner', kind: 'user', roles: [] };
  const canvas = createDesignCanvas({ store, principal, policy: { authorize: () => 'allow' },
    html: createCanvasHtmlPort({ scan: scanHtmlRegions }) });
  const registry = createToolRegistry({});
  canvas.register({ registry });
  const executor = createToolExecutor({ registry }, { delegate: {} });
  const turn = { boardId, principal, run: { id: 'constraints' } };
  const pin = (handle, expectedRevision, horizontal) => executor.execute({ ...turn, toolId: 'design.screen.setConstraints',
    input: { boardId, screenId, handle, expectedRevision, position: 'absolute', horizontal, vertical: { pin: 'start', offset: 0 } } });
  assert.deepEqual((await pin('scale', 0, { pin: 'scale', start: 10, end: 20 })).output, { revision: 1 });
  assert.deepEqual((await pin('center', 1, { pin: 'center' })).output, { revision: 2 });
  await canvas.finishTurn({ ...turn, status: 'completed' });

  const url = await serveCanvasFixture(t);
  const browser = await launchChromium(t);
  await browser.open(url);
  await browser.waitFor('Boolean(window.canvasSmoke?.measureConstraintResize)');
  const saved = (await store.read({ boardId })).screens[0].html;
  assert.deepEqual(await browser.eval(`window.canvasSmoke.measureConstraintResize(${JSON.stringify(saved)})`), [
    [{ x: 40, width: 280 }, { x: 160, width: 80 }],
    [{ x: 80, width: 560 }, { x: 360, width: 80 }],
  ]);
});

test('Chromium runs axe offline and cleans up the shared lint frame', { timeout }, async (t) => {
  let requests = 0;
  const assets = createServer((_request, response) => { requests++; response.writeHead(404).end(); });
  await new Promise(resolve => assets.listen(0, '127.0.0.1', resolve));
  t.after(() => assets.close());
  const asset = JSON.stringify(`http://127.0.0.1:${assets.address().port}/blocked.png`);
  const url = await serveCanvasFixture(t);
  const browser = await launchChromium(t);
  await browser.open(url);
  await browser.waitFor('typeof window.canvasSmoke?.audit === "function"');
  const result = await browser.eval(`window.canvasSmoke.audit(${asset})`);
  assert.equal(result.contrast, true);
  assert.deepEqual(result.audit.filter(row => row.rule === 'button-name'), [
    { rule: 'button-name', handle: 'a["first"]' }, { rule: 'button-name' },
  ]);
  assert.equal(result.peakFrames, 1);
  assert.equal(result.scriptCount, 0);
  assert.equal(result.framesRemaining, 0);
  assert.equal(requests, 0);
});

async function clickDrawingMenu(browser, action) {
  const menu = '[data-testid="main-menu-trigger"]';
  const item = `[data-testid="sketch-menu-export-${action}"]`;
  if (!await browser.eval(`!!document.querySelector('${item}')?.getBoundingClientRect().width`)) {
    await browser.eval(`document.querySelector('${menu}').click()`);
  }
  await browser.waitFor(`document.querySelector('${item}')?.getBoundingClientRect().width > 0`);
  assert.equal(await browser.eval(`document.querySelector('${item}').disabled`), false);
  await browser.eval(`document.querySelector('${item}').click()`);
}

test('Chromium saves a real drawing SVG path, rejects external references, and still saves PNG', { timeout }, async (t) => {
  const url = await serveCanvasFixture(t);
  const browser = await launchChromium(t);
  await browser.open(url + '?drawing');
  await browser.waitFor('!!document.querySelector(\'[data-testid="toolbar-freedraw"]\')');
  await selectTool(browser, 'freedraw');
  await drag(browser, { x: 570, y: 420 }, { x: 645, y: 444 });

  await clickDrawingMenu(browser, 'svg');
  await browser.waitFor('window.drawingExports.svg.length === 1');
  const [drawing] = await browser.eval('window.drawingExports.svg');
  assert.equal(drawing.mime, 'image/svg+xml');
  assert.equal(drawing.namespace, 'http://www.w3.org/2000/svg');
  assert.match(drawing.path, /^M[\s\S]+[LQCS]/u);

  await browser.eval('window.blockDrawingExport()');
  await clickDrawingMenu(browser, 'svg');
  await browser.waitFor(`document.querySelector('.jini-toast-message')?.textContent === 'Could not export drawing SVG'`);
  assert.match(await browser.eval(`document.querySelector('.jini-toast-details')?.textContent`),
    /^Drawing SVG contains an external or unsupported reference\. Details: canvas\.document\.unsafe$/u);
  assert.deepEqual(await browser.eval('window.drawingExports'), { svg: [drawing], png: [] });

  await clickDrawingMenu(browser, 'image');
  await browser.waitFor('window.drawingExports.png.length === 1');
  assert.deepEqual(await browser.eval('window.drawingExports.png'), ['fixture.png:137,80,78,71,13,10,26,10']);
});

test('Electron rasterizes the same screen and exports the composed board through native APIs', {
  timeout,
  skip: process.env.CANVAS_TEST_ELECTRON !== '1' && 'Set CANVAS_TEST_ELECTRON=1 in an Electron-ready environment.',
}, async (t) => {
  const url = await serveCanvasFixture(t);
  const artifacts = await runElectron(t, url);
  assert.ok(artifacts.cards >= 2);
  assert.deepEqual(artifacts.geometry, geometry);
  assert.deepEqual(artifacts.belowFoldPixel, [255, 0, 0, 255]);
  assert.equal(artifacts.signature, '137,80,78,71,13,10,26,10');
  assert.match(artifacts.pdf, /^%PDF-/u);
  assert.ok(artifacts.pdfBytes > 1000);
});

test('a narrow host can fit, zoom and drag a fixed card after its ancestor starts scrolling', { timeout }, async t => {
  const url = await serveCanvasFixture(t);
  const browser = await launchChromium(t);
  await browser.open(url + '?narrow');
  await browser.waitFor('window.canvasSmoke?.cards().length === 12');
  await browser.eval('window.canvasSmoke.fit()');
  await browser.waitFor('window.canvasSmoke.zoom() === 0.5');
  assert.equal(await browser.eval('document.querySelector("main").clientWidth'), 580);
  assert.equal(await browser.eval(`!!document.querySelector('[data-testid="toolbar-image"]')`), false);
  await browser.eval('window.canvasSmoke.changeZoom(0.6)');
  await browser.waitFor('window.canvasSmoke.zoom() === 0.6');
  await browser.eval(`(() => {
    const host = document.querySelector('main');
    host.style.overflowY = 'auto';
    host.scrollTop = 100;
    return new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done(true))));
  })()`);
  assert.equal(await browser.eval('document.querySelector("main").scrollTop'), 100);
  const point = await visibleCard(browser, 'card-5');
  await drag(browser, point, { x: point.x + 28, y: point.y + 20 });
  await browser.waitFor('window.canvasSmoke.screen("card-5").x > 2190');
  const screen = await browser.eval('window.canvasSmoke.screen("card-5")');
  assert.equal(screen.width, 390);
  assert.equal(screen.height, 720);
  assert.equal(await browser.eval('window.canvasSmoke.screen("card-6").x'), 2628);
});

test('Chromium navigates lint findings by keyboard and drops obsolete revisions', { timeout }, async t => {
  const url = await serveCanvasFixture(t);
  const browser = await launchChromium(t);
  await browser.open(url + '?lint');
  const schedule = 'document.querySelector("[aria-label=Schedule]")';
  const detail = 'document.querySelector("[aria-label=\\\"Session detail\\\"]")';
  const advance = 'document.querySelector("#root > button")';
  await browser.waitFor(`Boolean(${schedule}?.querySelector("button"))`);
  assert.match(await browser.eval(`${schedule}.textContent`), /Full source.*Contrast skipped.*Audit skipped.*Name the summary button/u);
  assert.match(await browser.eval(`${detail}.textContent`), /Handled source only.*summary handle is duplicated/u);
  assert.equal(await browser.eval(`${detail}.querySelector("button").disabled`), true);

  await browser.eval(`${advance}.focus()`);
  await browser.key({ type: 'rawKeyDown', key: 'Tab', windowsVirtualKeyCode: 9 });
  await browser.key({ type: 'keyUp', key: 'Tab', windowsVirtualKeyCode: 9 });
  assert.equal(await browser.eval(`document.activeElement === ${schedule}.querySelector("button")`), true);
  // Space activates a focused native button on key release.
  await browser.key({ type: 'rawKeyDown', key: ' ', code: 'Space', windowsVirtualKeyCode: 32 });
  await browser.key({ type: 'keyUp', key: ' ', code: 'Space', windowsVirtualKeyCode: 32 });
  await browser.waitFor('document.querySelector("output").textContent === "schedule/summary"');
  assert.equal(await browser.eval('document.querySelector("output").textContent'), 'schedule/summary');

  await browser.eval(`${advance}.click()`);
  await browser.waitFor('typeof window.finishStaleLint === "function"');
  assert.equal(await browser.eval(`Boolean(${schedule})`), false);
  await browser.eval(`${advance}.click()`);
  await browser.waitFor('document.querySelector("[aria-label=\\\"Screen lint\\\"]").textContent.includes("No findings")');
  assert.equal(await browser.eval('window.finishStaleLint()'), true);
  assert.equal(await browser.eval(`Boolean(${schedule}.querySelector("button"))`), false);
});

test('Chromium layout panel fences keyboard edits, reloads measurements and retains a conflicting draft', { timeout }, async t => {
  const url = await serveCanvasFixture(t);
  const browser = await launchChromium(t);
  await browser.open(url + '?layout-panel');
  const panel = 'document.querySelector("[aria-label=Layout]")';
  const field = name => `${panel}.querySelector('[name="${name}"]')`;
  const submit = `${panel}.querySelector('button[type=submit]')`;
  const choose = async (name, key, code) => {
    await browser.eval(`${field(name)}.focus()`);
    await browser.key({ type: 'rawKeyDown', key, windowsVirtualKeyCode: code });
    await browser.key({ type: 'keyUp', key, windowsVirtualKeyCode: code });
  };
  const apply = async () => {
    await browser.eval(`${submit}.focus()`);
    await browser.key({ type: 'rawKeyDown', key: ' ', code: 'Space', windowsVirtualKeyCode: 32 });
    await browser.key({ type: 'keyUp', key: ' ', code: 'Space', windowsVirtualKeyCode: 32 });
  };

  await browser.waitFor(`${panel}?.textContent.includes("Width 100 px")`);
  await choose('sizing', 'ArrowDown', 40);
  await apply();
  await browser.waitFor(`${panel}.textContent.includes("Width 240 px")`);
  const address = { boardId: 'fixture', screenId: 'schedule', handle: 'summary' };
  assert.deepEqual(await browser.eval('window.layoutWrites'), [
    { ...address, expectedRevision: 7, child: { sizing: 'hug' } },
  ]);

  await choose('mode', 'End', 35);
  assert.equal(await browser.eval(`${field('columns')}.value`), '2');
  await choose('mode', 'ArrowUp', 38);
  await choose('direction', 'End', 35);
  assert.equal(await browser.eval(field('columns')), null);
  await choose('mode', 'End', 35);
  assert.equal(await browser.eval(field('direction')), null);
  await choose('columns', 'ArrowUp', 38);
  await apply();
  await browser.waitFor(`${panel}.querySelector('[role=alert]')?.textContent === "Layout change conflicted"`);
  assert.deepEqual(await browser.eval('window.layoutWrites.slice(1)'), [
    { ...address, expectedRevision: 8, container: { mode: 'grid', columns: 3, align: 'stretch', justify: 'start' } },
  ]);
  assert.equal(await browser.eval(`${field('mode')}.value`), 'grid');
  assert.equal(await browser.eval(`${field('columns')}.value`), '3');
});

test('Chromium plays scaled hotspots in sandboxed previews and contains overlay focus', { timeout }, async (t) => {
  const url = await serveCanvasFixture(t);
  const browser = await launchChromium(t);
  const route = url + '?prototype';
  await browser.open(route);
  await browser.waitFor('Boolean(document.querySelector(\'[aria-label="Next screen"]\'))');
  assert.deepEqual(await browser.eval(`(() => {
    const frame = document.querySelector('iframe');
    const { x, y, width, height } = document.querySelector('[aria-label="Next screen"]').getBoundingClientRect();
    return { x, y, width, height, sandbox: frame.getAttribute('sandbox'), inert: frame.inert };
  })()`), { x: 20, y: 30, width: 50, height: 25, sandbox: '', inert: true });

  // Click an authored download link outside the hotspot layer, then the nested link inside it.
  await click(browser, { x: 165, y: 14 });
  await click(browser, { x: 42, y: 45 });
  await browser.waitFor('Boolean(document.querySelector(\'[aria-label="Open overlay"]\'))');
  const hover = await browser.eval(`(() => {
    const { x, y, width, height } = document.querySelector('[aria-label="Open overlay"]').getBoundingClientRect();
    return { x: x + width / 2, y: y + height / 2 };
  })()`);
  await browser.mouse({ type: 'mouseMoved', ...hover });
  await browser.waitFor('Boolean(document.querySelector(\'dialog[open] [aria-label="Close details"]\'))');
  const label = 'document.activeElement.getAttribute("aria-label") ?? document.activeElement.textContent';
  assert.equal(await browser.eval(label), 'Back');
  for (const expected of ['Close details', 'Back']) {
    await browser.key({ type: 'keyDown', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
    await browser.key({ type: 'keyUp', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
    assert.equal(await browser.eval(label), expected);
  }
  await browser.key({ type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await browser.key({ type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await browser.waitFor('Boolean(!document.querySelector("dialog") && document.querySelector(\'iframe[title="Second screen"]\'))');
  await browser.eval('document.querySelector("button").click()');
  await browser.waitFor('Boolean(document.querySelector(\'iframe[title="Start screen"]\'))');
  assert.equal(await browser.eval('location.href'), route);
  assert.deepEqual(await browser.eval('window.prototypeStatus()'), { errors: [], revision: 0, saved: null });
});

test('Chromium animates prototype push and dissolve and cleans up on instant fallback', { timeout }, async (t) => {
  const url = await serveCanvasFixture(t);
  const browser = await launchChromium(t);
  for (const mode of ['push', 'dissolve', 'unsupported', 'reduced']) {
    await browser.open(`${url}?prototype&transition=${mode}`);
    await browser.waitFor(`Boolean(document.querySelector('[aria-label="Next screen"]'))`);
    const effect = await browser.eval(`(async () => {
      const start = document.startViewTransition.bind(document);
      let transition;
      document.startViewTransition = callback => transition = start(callback);
      if ('${mode}' === 'unsupported') document.startViewTransition = undefined;
      if ('${mode}' === 'reduced') window.matchMedia = () => ({ matches: true });
      document.querySelector('[aria-label="Next screen"]').click();
      if (!transition) return null;
      await transition.ready;
      const wrapper = document.querySelector('[style*="view-transition-name"]');
      const name = wrapper.style.viewTransitionName;
      const pseudo = part => getComputedStyle(document.documentElement, '::view-transition-' + part + '(' + name + ')');
      return {
        incoming: pseudo('new').animationName.replace(name, 'prototype'),
        outgoing: pseudo('old').animationName.replace(name, 'prototype'),
        keyframes: [...document.styleSheets].flatMap(sheet => [...sheet.cssRules])
          .filter(rule => rule.name?.startsWith(name))
          .map(rule => rule.cssRules[0].style.transform),
      };
    })()`);
    if (mode === 'push') {
      assert.deepEqual(effect, {
        incoming: 'prototype-in', outgoing: 'prototype-out',
        keyframes: ['translate(100%, 0%)', 'translate(-100%, 0%)'],
      });
    } else if (mode === 'dissolve') {
      assert.match(effect.incoming, /fade-in/);
      assert.match(effect.outgoing, /fade-out/);
    } else {
      assert.equal(effect, null);
    }
    await browser.waitFor(`Boolean(document.querySelector('iframe[title="Second screen"]')
      && document.querySelector('[aria-label="Open overlay"]')
      && !document.querySelector('[style*="view-transition-name"]'))`);
    assert.equal(await browser.eval(`[...document.head.querySelectorAll('style')]
      .some(style => style.textContent.includes('canvas-prototype-'))`), false);
    assert.equal(await browser.eval(`document.querySelectorAll('button').length`), 2);
  }
});

test('Chromium component panel switches variants, resets one property and detaches', { timeout }, async t => {
  const { createDesignCanvas, createCanvasHtmlPort } = await import('../../packages/canvas/dist/index.js');
  const { createSourceAnalysis } = await import('../../packages/canvas/dist/adapters/parse5/index.js');
  const { createMemoryCanvasStore } = await import('../../packages/canvas/dist/test-support/memory-store.js');
  const { createToolExecutor } = await import('../../packages/daemon/dist/index.js');
  const { scanHtmlRegions } = await import('../../packages/vibecoding/dist/html/node/index.js');
  const boardId = 'component-panel';
  const address = { boardId, screenId: 'demo', handle: 'card' };
  const slots = title => '<b data-prop="title">' + title + '</b><span data-prop="badge">Badge</span><i data-prop="icon"></i>';
  const seed = { id: boardId, revision: 0, items: [], drawing: [], instances: [], hotspots: [], tokens: [],
    components: [
      { id: 'safe', text: 'Icon' },
      { id: 'handled', text: 'Handled', html: '<i data-agent-element="inner"></i>' },
      { id: 'unsafe-variant', text: 'Variant', html: '<i></i>',
        variants: [{ key: { size: 'small' }, html: '<i data-agent-element="inner"></i>' }] },
      { id: 'chain', text: 'Chain', html: '<i data-prop="icon"></i>', properties: { icon: 'swap' } },
      { id: 'card', text: 'Card', html: slots('Default'), properties: { title: 'text', badge: 'boolean', icon: 'swap' },
        variants: [
          { key: { size: 'large', tone: 'quiet' }, html: slots('Large') },
          { key: { size: 'small', tone: 'strong' }, html: slots('Small') },
        ] },
    ],
    screens: [{ id: 'demo', html: '<section data-agent-element="card">Seed</section>',
      x: 0, y: 0, width: 320, height: 480, viewportWidth: 320 }] };
  const store = createMemoryCanvasStore({ boards: [seed] });
  const principal = { id: 'owner', kind: 'user', roles: [] };
  const canvas = createDesignCanvas({ store, principal, policy: { authorize: () => 'allow' },
    html: createCanvasHtmlPort({ scan: scanHtmlRegions, analyze: createSourceAnalysis() }) });
  const registry = createToolRegistry({});
  canvas.register({ registry });
  const executor = createToolExecutor({ registry }, { delegate: {} });
  const turn = { boardId, principal, run: { id: boardId } };
  const execute = command => executor.execute({ ...turn, ...command });
  const read = () => store.read({ boardId });

  assert.deepEqual((await execute({ toolId: 'design.component.bind',
    input: { ...address, expectedRevision: 0, componentId: 'card', props: { badge: false } } })).output, { revision: 1 });
  const browser = await launchChromium(t);
  await browser.open((await serveCanvasFixture(t)) + '?component-panel');
  await browser.waitFor('typeof window.publishComponent === "function"');
  await browser.eval('window.publishComponent(' + JSON.stringify(await read()) + ')');

  const panel = 'document.querySelector("[aria-label=Component]")';
  const selects = `${panel}.querySelectorAll("select")`;
  const variantApply = `${panel}.querySelector("fieldset fieldset button")`;
  const choose = (index, value) => browser.eval(`(() => {
    const select = ${selects}[${index}];
    select.value = ${JSON.stringify(value)};
    select.dispatchEvent(new Event("change", { bubbles: true }));
  })()`);
  const commit = async (button, toolId, revision, fields) => {
    await browser.eval(`window.componentCommand = undefined; ${button}.click()`);
    await browser.waitFor('Boolean(window.componentCommand)');
    const command = await browser.eval('window.componentCommand');
    assert.deepEqual(command, { toolId, input: { ...address, expectedRevision: revision, ...fields } });
    assert.deepEqual((await execute(command)).output, { revision: revision + 1 });
    await browser.eval('window.finishComponent(' + JSON.stringify(await read()) + ')');
    await browser.waitFor(`!${panel}.querySelector("fieldset")?.disabled`);
  };
  const preview = async () => browser.eval('window.canvasSmoke.componentPreview(' +
    JSON.stringify((await read()).screens[0].html) + ')');

  await browser.waitFor(`${selects}.length === 4`);
  assert.equal(await browser.eval(`${selects}[2].value`), 'false');
  assert.equal(await browser.eval(`${selects}[2].closest("label").textContent.endsWith("Explicit")`), true);
  assert.deepEqual(await browser.eval(`Array.from(${selects}[3].options, option => option.value)`), ['', 'safe']);
  await choose(0, 'small');
  assert.equal(await browser.eval(`${variantApply}.disabled`), true);
  await choose(1, 'strong');
  await commit(variantApply, 'design.component.setVariant', 1, { key: { size: 'small', tone: 'strong' } });
  assert.deepEqual(await preview(), { display: 'none', title: 'Small', elements: 0 });
  await commit(`${panel}.querySelector('[aria-label="Reset badge"]')`, 'design.component.resetProps', 2, { names: ['badge'] });
  assert.equal(await browser.eval(`${selects}[2].value`), '');
  assert.equal(await browser.eval(`${selects}[2].closest("label").textContent.endsWith("Inherited")`), true);
  assert.deepEqual(await preview(), { display: 'inline', title: 'Small', elements: 0 });
  const savedHtml = (await read()).screens[0].html;
  await commit(`${panel}.querySelector(":scope > fieldset > button:last-child")`, 'design.component.detach', 3, {});
  assert.deepEqual((await read()).instances, []);
  assert.equal((await read()).screens[0].html, savedHtml);
  assert.deepEqual(await preview(), { display: 'inline', title: 'Small', elements: 0 });
  await canvas.finishTurn({ ...turn, status: 'completed' });
});

test('Chromium animates smart shared regions and dissolves ambiguous matches', { timeout }, async (t) => {
  const url = await serveCanvasFixture(t);
  const browser = await launchChromium(t);
  for (const variant of ['one', 'overlap', 'ninth']) {
    await browser.open(`${url}?prototype&transition=smart&matches=${variant}`);
    await browser.waitFor(`Boolean(document.querySelector('[aria-label="Next screen"]'))`);
    const snapshots = await browser.eval(`(async () => {
      const start = document.startViewTransition.bind(document);
      const snapshots = [];
      function snapshot(title) {
        const frame = document.querySelector('iframe[title="' + title + '"]');
        const base = frame.getBoundingClientRect();
        const named = [...document.querySelectorAll('[style*="view-transition-name"]')];
        const regions = named.filter(element => element.style.viewTransitionName.includes('-region-'));
        return {
          unique: new Set(named.map(element => element.style.viewTransitionName)).size === named.length,
          regions: regions.map(region => {
            const box = region.getBoundingClientRect();
            const copy = region.querySelector('iframe');
            return {
              name: region.style.viewTransitionName,
              box: [box.x - base.x, box.y - base.y, box.width, box.height],
              inert: region.inert && copy.inert && copy.tabIndex === -1 && copy.getAttribute('sandbox') === ''
                && getComputedStyle(copy).pointerEvents === 'none' && copy.srcdoc === frame.srcdoc,
            };
          }),
          clip: frame.style.clipPath,
        };
      }
      const started = new Promise(resolve => {
        document.startViewTransition = callback => {
          snapshots.push(snapshot('Start screen'));
          const effect = start(async () => {
            await callback();
            snapshots.push(snapshot('Second screen'));
          });
          resolve(effect);
          return effect;
        };
      });
      document.querySelector('[aria-label="Next screen"]').click();
      const effect = await started;
      await effect.ready;
      const regionName = snapshots[0].regions[0]?.name;
      const motion = document.getAnimations().find(animation =>
        animation.effect.pseudoElement === '::view-transition-group(' + regionName + ')');
      const moving = motion?.effect.getKeyframes().some(frame => frame.transform
        && frame.transform !== getComputedStyle(document.documentElement, motion.effect.pseudoElement).transform) ?? false;
      await effect.finished;
      return { snapshots, moving };
    })()`);
    for (const shot of snapshots.snapshots) assert.equal(shot.unique, true);
    if (variant === 'one') {
      const [old, next] = snapshots.snapshots;
      assert.equal(snapshots.moving, true);
      assert.equal(old.regions.length, 1);
      assert.equal(next.regions.length, 1);
      assert.equal(old.regions[0].name, next.regions[0].name);
      assert.deepEqual(old.regions[0].box, [20, 125, 12, 12]);
      assert.deepEqual(next.regions[0].box, [100, 70, 6, 6]);
      assert.deepEqual(old.regions.map(region => region.inert), [true]);
      assert.deepEqual(next.regions.map(region => region.inert), [true]);
      assert.match(old.clip, /polygon\(evenodd, .*40px 250px/);
      assert.match(next.clip, /polygon\(evenodd, .*400px 280px/);
    } else {
      assert.deepEqual(snapshots.snapshots.map(shot => [shot.regions.length, shot.clip]), [[0, ''], [0, '']]);
    }
    await browser.waitFor(`document.querySelectorAll('iframe').length === 1
      && !document.querySelector('[style*="view-transition-name"]')
      && !document.querySelector('iframe').style.clipPath`);
    assert.deepEqual(await browser.eval('window.prototypeStatus()'), { errors: [], revision: 0, saved: null });
  }
});
