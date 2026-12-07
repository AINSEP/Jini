import assert from 'node:assert/strict';
import { test } from 'node:test';
import { launchChromium, runElectron, serveCanvasFixture } from './canvas-runtime.mjs';
import { click, drag, selectTool, visibleCard } from './canvas-gestures.mjs';

// Run against the built Canvas entries. Set CANVAS_CHROMIUM_BIN when Chromium is not on PATH.
const timeout = 90_000;
const geometry = { x: 0, y: 0, width: 200, height: 600, scale: 2, truncated: false };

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
