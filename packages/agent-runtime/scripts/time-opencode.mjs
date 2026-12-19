// Run on a machine with OpenCode installed and configured for inference.
import { spawn } from 'node:child_process';
import { performance } from 'node:perf_hooks';

function timeRun({ label, prompt }, _optional = {}) {
  return new Promise((resolve, reject) => {
    const start = performance.now();
    const child = spawn('opencode', ['run', prompt], { stdio: ['ignore', 'pipe', 'inherit'] });
    let spawnMs;
    let firstStdoutMs;
    child.once('spawn', () => { spawnMs = performance.now() - start; });
    child.stdout.resume();
    child.stdout.once('data', () => { firstStdoutMs = performance.now() - start; });
    child.once('error', reject);
    child.once('close', (code, signal) => {
      // Failed invocations provide no comparable inference sample.
      if (code !== 0 || firstStdoutMs === undefined) {
        reject(new Error(`${label}: OpenCode produced no successful sample (exit ${code}, signal ${signal})`));
        return;
      }
      resolve({ label, spawnMs, firstStdoutMs, totalMs: performance.now() - start });
    });
  });
}

const prompt = process.argv.slice(2).join(' ') || 'Reply with exactly: OK';
try {
  // A fresh subprocess for each sample. The second run can reuse caches filled by the first.
  for (const label of ['cold', 'warm']) {
    const sample = await timeRun({ label, prompt });
    console.log(JSON.stringify(sample));
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
