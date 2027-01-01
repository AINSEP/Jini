import { setTimeout as delay } from 'node:timers/promises';
import { expect, test } from 'vitest';
import { ProgramRefusal, runProgram, type ProgramInput, type ProgramRequest } from '../process.js';

function run(script: string, options: Partial<ProgramRequest> = {}) {
  return runProgram({
    command: process.execPath,
    args: ['-e', script],
    signal: new AbortController().signal,
    timeout: 10_000,
    label: 'Test program',
    maxStdout: 4096,
    messages: { timeout: 'deadline', overflow: 'output limit', refused: 'invalid input' },
    ...options,
  });
}

test('passes literal arguments and uses only the supplied environment with an empty PATH', async () => {
  const result = await run('', {
    args: ['-e', 'console.log(JSON.stringify([process.argv.slice(1), process.env]))', 'a b', '$HOME', '*'],
    env: { EXTRA: 'yes', Path: 'ignored' },
  });
  expect(JSON.parse(result)).toEqual([['a b', '$HOME', '*'], { EXTRA: 'yes', PATH: '', LANG: 'C', LC_ALL: 'C' }]);
  await expect(run('', { command: 'node' })).rejects.toThrow('absolute');
});

test('passes a caller-supplied PATH without inheriting the parent environment', async () => {
  const result = await run('console.log(JSON.stringify(process.env))', {
    env: { PATH: '/host/tools', Path: 'ignored' },
  });
  expect(JSON.parse(result)).toEqual({ PATH: '/host/tools', LANG: 'C', LC_ALL: 'C' });
});

test('streaming preserves UTF-8 split across pipe writes and returns no buffered stdout', async () => {
  const chunks: string[] = [];
  const result = await run('process.stdout.write(Buffer.from([0xe2])); setTimeout(() => process.stdout.write(Buffer.from([0x82,0xac])), 50)', {
    output: part => chunks.push(part),
  });
  expect(chunks.join('')).toBe('€');
  expect(result).toBe('');
});

test('caps byte output in both buffered and streamed mode', async () => {
  const overflow = new ProgramRefusal('overflow', 'output limit');
  await expect(run("process.stdout.write('€')", { maxStdout: 2 })).rejects.toEqual(overflow);
  const chunks: string[] = [];
  await expect(run("process.stdout.write('€')", { maxStdout: 2, output: part => chunks.push(part) })).rejects.toEqual(overflow);
  expect(chunks).toEqual([]);
});

test('distinguishes input refusal, launch error, signal, and unexpected exit with bounded stderr', async () => {
  await expect(run('process.exitCode = 3')).rejects.toMatchObject({ reason: 'refused', message: 'invalid input' });
  await expect(run("process.exitCode = 3; process.stderr.write('0'.repeat(9000) + 'XYZ')", { refuses: () => false })).rejects.toMatchObject({
    name: 'ProgramFailure', message: 'Test program exited with code 3.', stderr: '0'.repeat(8189) + 'XYZ',
  });
  await expect(run("process.kill(process.pid, 'SIGKILL')")).rejects.toMatchObject({ name: 'ProgramFailure', message: expect.stringContaining('SIGKILL') });
  await expect(run('', { command: process.execPath + '-does-not-exist' })).rejects.toMatchObject({ code: 'ENOENT' });
});

test('times out a running process and rejects a pre-aborted launch with the reason', async () => {
  await expect(run('setInterval(() => {}, 500)', { timeout: 100 })).rejects.toMatchObject({ reason: 'timeout', message: 'deadline' });
  const reason = new Error('already aborted');
  await expect(run('', { signal: AbortSignal.abort(reason), started: () => { throw new Error('spawned'); } })).rejects.toBe(reason);
});

const stderrTail = '0'.repeat(8189) + 'XYZ';
const writeStderr = "require('node:fs').writeSync(2, '0'.repeat(9000) + 'XYZ');";

test('retains bounded stderr on timeout without changing the refusal', async () => {
  const execution = run(writeStderr + 'setInterval(() => {}, 500)', { timeout: 1000 });
  await expect(execution).rejects.toEqual(new ProgramRefusal('timeout', 'deadline'));
  expect(execution.stderr).toBe(stderrTail);
});

test('retains bounded stderr on overflow without changing the refusal', async () => {
  const execution = run(writeStderr + "setTimeout(() => process.stdout.write('overflow'), 100)", { maxStdout: 1 });
  await expect(execution).rejects.toEqual(new ProgramRefusal('overflow', 'output limit'));
  expect(execution.stderr).toBe(stderrTail);
});

test.each([Object.freeze(new Error('cancelled')), 'cancelled', null])(
  'retains bounded stderr when aborting with %s',
  async reason => {
    const controller = new AbortController();
    const execution = run(writeStderr + "setTimeout(() => process.stdout.write('ready'), 100); setInterval(() => {}, 500)", {
      signal: controller.signal,
      output: () => controller.abort(reason),
    });
    await expect(execution).rejects.toBe(reason);
    expect(execution.stderr).toBe(stderrTail);
  },
);

test('interactive stdin receives data and safely discards writes after exit', async () => {
  let writer: ProgramInput | undefined;
  const result = await run('process.stdin.pipe(process.stdout)', {
    input(stdin) {
      writer = stdin;
      stdin.write('hello');
      stdin.end();
    },
  });
  expect(result).toBe('hello');
  expect(() => { writer!.write('late'); writer!.end(); }).not.toThrow();
  await expect(run('process.stdin.pipe(process.stdout)')).resolves.toBe('');
  // Each of the two real child launches keeps its own 10-second deadline.
}, 25_000);

test('aborts a detached launch and escalates when the leader ignores SIGTERM', async () => {
  const abort = new AbortController();
  const stopped = new Error('stopped');
  const startedAt = Date.now();
  await expect(run("process.on('SIGTERM', () => {}); process.stdout.write('ready'); setInterval(() => {}, 500)", {
    signal: abort.signal,
    output: () => abort.abort(stopped),
  })).rejects.toBe(stopped);
  expect(Date.now() - startedAt).toBeGreaterThanOrEqual(1400);
});

test('bounds pipe draining when a descendant keeps the descriptors open', async () => {
  const startedAt = Date.now();
  await expect(run(`
    const {spawn} = require('node:child_process');
    spawn(process.execPath, ['-e', 'setTimeout(() => {}, 4500)'], {stdio: 'inherit'}).unref();
    process.stdout.write('done');
  `)).resolves.toBe('done');
  expect(Date.now() - startedAt).toBeLessThan(4200);
});

test('kills a group member after abort even when the leader exits first', async () => {
  const abort = new AbortController();
  const stopped = new Error('stopped with descendant');
  let pid: number | undefined;
  await expect(run(`
    const { spawn } = require('node:child_process');
    spawn(process.execPath, ['-e', "process.on('SIGTERM',()=>{}); console.log(process.pid); setInterval(()=>{},500)"], {stdio:'inherit'});
    setInterval(()=>{},500);
  `, {
    signal: abort.signal,
    output: text => {
      pid = Number(text.trim());
      abort.abort(stopped);
    },
  })).rejects.toBe(stopped);
  await expectProcessStopped(pid!);
});

async function expectProcessStopped(pid: number) {
  // Linux may retain the killed member as a zombie if the container init has not reaped it.
  if (process.platform === 'linux') {
    const { readFile } = await import('node:fs/promises');
    await expect.poll(async () => {
      const stat = await readFile('/proc/' + pid + '/stat', 'utf8').catch(() => '');
      return stat === '' || /\) Z /.test(stat);
    }).toBe(true);
  } else {
    await delay(50);
    expect(() => process.kill(pid!, 0)).toThrow();
  }
}

test.skipIf(process.platform === 'win32').each([0, 3])('cleans up descendants with closed pipes after exit %i', async exitCode => {
  let output = '';
  const execution = run(`
    const { spawn } = require('node:child_process');
    const script = "const { closeSync } = require('node:fs'); closeSync(1); closeSync(2); setInterval(() => {}, 500)";
    const child = spawn(process.execPath, ['-e', script], { stdio: 'inherit' });
    child.unref();
    console.log(child.pid);
    process.exitCode = ${exitCode};
  `, { output: part => { output += part; } });
  try {
    if (exitCode === 0) await expect(execution).resolves.toBe('');
    else await expect(execution).rejects.toMatchObject({ reason: 'refused' });
    const pid = Number(output.trim());
    expect(pid).toBeGreaterThan(0);
    await expectProcessStopped(pid);
  } finally {
    // Clean up the fixture even if the regression leaves it running.
    const pid = Number(output.trim());
    if (pid > 0) {
      try { process.kill(pid, 'SIGKILL'); } catch { /* Already gone. */ }
    }
  }
});

test('records a bounded helper once for each exit, including failure to spawn', async () => {
  const rows: unknown[] = [];
  const parent = '00-' + '1'.repeat(32) + '-' + '2'.repeat(16) + '-01';
  const options = { observability: { activeTraceparent: () => parent, recordFinished: (row: unknown) => { rows.push(row); } },
    env: { PRIVATE: 'violet-planet' }, label: 'unsafe argument violet-planet' };
  await expect(run("console.error('stderr',process.env.PRIVATE);process.stdout.write(process.env.TRACEPARENT || '')", options)).resolves.toBe(parent);
  await expect(run('', { ...options, command: process.execPath + '-absent' })).rejects.toBeDefined();
  await expect(run('setInterval(()=>{},1000)', { ...options, timeout: 80 })).rejects.toThrow('deadline');
  expect(rows).toMatchObject([
    { durationMs: expect.any(Number), attributes: { started: 1, exitCode: 0, stoppedBy: 'self', stderr: expect.stringContaining('stderr') } },
    { attributes: { started: 0 } }, { attributes: { started: 1, stoppedBy: 'timeout' } },
  ]);
  expect(JSON.stringify(rows)).not.toContain('violet-planet');
  await expect(run("process.stdout.write('ok')", { observability: { recordFinished() { throw new Error('offline'); } } })).resolves.toBe('ok');
});

test('caller cancellation stays host initiated even with a timeout-shaped reason', async () => {
  const controller = new AbortController();
  const reason = new ProgramRefusal('timeout', 'outer timer');
  const rows: unknown[] = [];
  await expect(run('setInterval(()=>{},1000)', { signal: controller.signal, started: () => controller.abort(reason),
    observability: { recordFinished: row => { rows.push(row); } } })).rejects.toBe(reason);
  expect(rows).toMatchObject([{ outcome: 'cancelled', attributes: { stoppedBy: 'host' } }]);
});
