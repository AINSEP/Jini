import { isMainThread } from 'node:worker_threads';

function writeExport() {
  throw new Error(isMainThread ? 'Export failed' : 'Renderer failed');
}

writeExport();
