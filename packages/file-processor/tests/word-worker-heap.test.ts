import { expect, test } from 'vitest';
import { runWordWorker } from '../src/read/mammoth-text.js';

/** A parser that holds `nodes` small objects, as a large document's parsed tree does. 100,000 take about 90 MB. */
function parserHolding(nodes: number): URL {
  return new URL(`data:text/javascript,${encodeURIComponent(`
    import { parentPort } from 'node:worker_threads';
    const kept = [];
    for (let i = 0; i < ${nodes}; i += 1) kept.push({ type: 'run', index: i, children: new Array(100).fill(i) });
    parentPort.postMessage('kept ' + kept.length);
  `)}`);
}

test('a parser that needs more than 96 MB for a large document finishes', async () => {
  await expect(runWordWorker({ worker: parserHolding(250_000), workerData: {} })).resolves.toBe('kept 250000');
}, 20_000);

test('a parser whose memory keeps growing is still stopped', async () => {
  await expect(runWordWorker({ worker: parserHolding(5_000_000), workerData: {} })).rejects.toMatchObject({ reason: 'memory' });
}, 20_000);
