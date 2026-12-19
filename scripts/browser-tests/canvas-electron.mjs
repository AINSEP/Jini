import { app, BrowserWindow } from 'electron';
import { writeSync } from 'node:fs';
import { pollUntil } from './canvas-devtools.mjs';

app.disableHardwareAcceleration();
app.on('window-all-closed', () => {});
let step = 'starting the headless application';
const deadline = setTimeout(() => {
  writeSync(2, `Electron fixture timed out while ${step}.\n`);
  app.exit(1);
}, 45_000);

async function captureFixture() {
  const window = new BrowserWindow({
    width: 1400, height: 840, show: true,
    webPreferences: { offscreen: true, sandbox: true, contextIsolation: true },
  });
  try {
    const page = window.webContents;
    step = 'loading the board';
    await window.loadURL(process.argv.at(-1));
    step = 'mounting the board cards';
    // Headless window managers can clamp native width, and the board culls offscreen cards.
    await pollUntil(() => page.executeJavaScript('window.canvasSmoke?.cards().length >= 2'), 'the Electron board cards');
    const cards = await page.executeJavaScript('window.canvasSmoke.cards().length');
    step = 'rasterizing the below-fold screen';
    const { geometry, belowFoldPixel, signature } = await page.executeJavaScript('window.canvasSmoke.capture()');
    step = 'printing the board PDF';
    const pdf = await page.printToPDF({ printBackground: true, landscape: true });
    // The browser adapter supplies PNG pixels without relying on a visible Electron compositor.
    return {
      cards, geometry, belowFoldPixel, signature,
      pdf: pdf.subarray(0, 5).toString(), pdfBytes: pdf.length,
    };
  } finally { window.destroy(); }
}

async function main() {
  try {
    await app.whenReady();
    const artifacts = await captureFixture();
    clearTimeout(deadline);
    writeSync(1, `canvas-native-artifacts=${JSON.stringify(artifacts)}\n`);
    app.exit(0);
  } catch {
    clearTimeout(deadline);
    writeSync(2, `Electron fixture failed while ${step}.\n`);
    app.exit(1);
  }
}

// A main-module top-level await would hold Electron's own dispatch of the ready event.
void main();
