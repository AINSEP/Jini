// Launch this entry with the Electron binary used by the host application.
import assert from 'node:assert/strict';
import { app, BrowserWindow } from 'electron';
import { createElectronSlideCapture } from '../dist/slides/capture-electron.js';

async function smoke() {
  await app.whenReady();
  const capture = await createElectronSlideCapture(BrowserWindow)({ scale: 1 });
  try {
    await capture.load('<!doctype html><style>body{margin:0;background:orange}</style><p>Slide capture smoke</p>');
    const png = Buffer.from((await capture.captureScreenshot({})).bytes);
    assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
    assert.equal(png.readUInt32BE(16), 960);
    assert.equal(png.readUInt32BE(20), 540);
    assert.equal(Buffer.from(await capture.print()).subarray(0, 5).toString(), '%PDF-');
    console.log(`Electron ${process.versions.electron} captured a 960 × 540 PNG and printed a PDF.`);
  } finally {
    await capture.close();
  }
}

// Electron waits for its ES module entry point to finish before emitting ready.
void smoke().then(() => app.exit(0), error => {
  console.error(error);
  app.exit(1);
});
