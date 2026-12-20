import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { reportMissingEngine } from '../base/optional-engine.js';

export function readDejaVuFont(): Promise<Buffer> {
  try {
    return readFile(createRequire(import.meta.url).resolve('dejavu-fonts-ttf/ttf/DejaVuSans.ttf'));
  } catch (cause) {
    reportMissingEngine(cause, ['dejavu-fonts-ttf']);
  }
}
