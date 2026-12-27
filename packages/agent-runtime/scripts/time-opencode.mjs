// Run on a machine with OpenCode installed and configured for inference.
import { spawn } from 'node:child_process';
import { performance } from 'node:perf_hooks';
import { createInterface } from 'node:readline';
import { parseArgs } from 'node:util';

function classifyFrame(line) {
  let frame;
  try {
    frame = JSON.parse(line);
  } catch {
    // CLI diagnostics can share stdout with the JSON event stream.
    return undefined;
  }
  if (frame?.type === 'error') return 'error';
  if (frame?.type === 'text' && frame.part?.text?.trim()) return 'provider';
  if (frame?.type === 'tool_use' && frame.part?.tool) return 'provider';
  return undefined;
}

function observeOutput({ stdout, elapsed }) {
  const output = { firstStdoutMs: undefined, firstProviderOutputMs: undefined, failed: false };
  stdout.once('data', () => { output.firstStdoutMs = elapsed(); });
  const lines = createInterface({ input: stdout, crlfDelay: Infinity });
  lines.on('line', line => {
    const frame = classifyFrame(line);
    if (frame === 'error') output.failed = true;
    if (frame === 'provider') output.firstProviderOutputMs ??= elapsed();
  });
  return output;
}

function timeRun({ label, model, prompt }) {
  const args = ['run', '--format', 'json'];
  if (model) args.push('--model', model);
  args.push('--', prompt);
  return new Promise((resolve, reject) => {
    const start = performance.now();
    const elapsed = () => performance.now() - start;
    const child = spawn('opencode', args, { stdio: ['ignore', 'pipe', 'inherit'], timeout: 120_000 });
    let spawnMs;
    child.once('spawn', () => { spawnMs = elapsed(); });
    const output = observeOutput({ stdout: child.stdout, elapsed });
    child.once('error', reject);
    child.once('close', (code, signal) => {
      // Failed invocations provide no comparable inference sample.
      // The CLI can exit zero after a provider error, so require a successful inference frame.
      const { failed, firstStdoutMs, firstProviderOutputMs } = output;
      if (code !== 0 || failed || firstProviderOutputMs === undefined) {
        reject(new Error(`${label}: OpenCode produced no successful sample (exit ${code}, signal ${signal})`));
        return;
      }
      resolve({ label, model, spawnMs, firstStdoutMs, firstProviderOutputMs, totalMs: elapsed() });
    });
  });
}

try {
  const { values, positionals } = parseArgs({ options: { model: { type: 'string' } }, allowPositionals: true });
  const prompt = positionals.join(' ') || 'Reply with exactly: OK';
  // A fresh subprocess for each sample. The second run can reuse caches filled by the first.
  for (const label of ['cold', 'warm']) {
    console.log(JSON.stringify(await timeRun({ label, model: values.model, prompt })));
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
