import { expect, test, vi } from 'vitest';
import { openNativeProgramProvider, type NativeProgramProviderOptions } from '../process.js';

const request = {
  args: ['-e', 'console.log("1.2.3")'],
  timeout: 5_000,
  label: 'Test executable',
  maxStdout: 32,
  messages: { timeout: 'deadline', overflow: 'output limit', refused: 'invalid input' },
};
const options: NativeProgramProviderOptions = {
  command: process.execPath,
  maxStderr: 2,
  version: { ...request, accepts: version => version === '1.2.3' },
};
const signal = new AbortController().signal;

test('checks compatibility through the injected execution port', async () => {
  const launch = vi.fn().mockResolvedValue('1.2.4\n');
  await expect(openNativeProgramProvider({ ...options, launch }, signal)).rejects.toThrow('Unsupported native program version');
  expect(launch).toHaveBeenCalledOnce();
  expect(launch).toHaveBeenCalledWith(expect.objectContaining({ command: process.execPath, maxStdout: 32, maxStderr: 2 }));
});

test('keeps subsequent launches bound to the checked configuration', async () => {
  const launch = vi.fn().mockResolvedValue('1.2.3');
  const environment = { FIXTURE: 'original' };
  const configuration = { ...options, launch, env: environment };
  const provider = await openNativeProgramProvider(configuration, signal);
  configuration.command = 'replacement';
  configuration.maxStderr = 256;
  environment.FIXTURE = 'replacement';
  await provider.run(request, signal);
  expect(launch).toHaveBeenLastCalledWith(expect.objectContaining({
    command: process.execPath, maxStderr: 2, env: { FIXTURE: 'original' },
  }));
  await provider.dispose();
});

test('applies the byte cap to streamed diagnostics and reports unexpected exits', async () => {
  const provider = await openNativeProgramProvider(options, signal);
  const stderrOutput = vi.fn();
  await expect(provider.run({ ...request, args: ['-e', 'process.stderr.write("€")'], stderrOutput }, signal))
    .rejects.toMatchObject({ reason: 'overflow' });
  expect(stderrOutput).not.toHaveBeenCalled();
  await expect(provider.run({ ...request, args: ['-e', 'process.exit(2)'] }, signal))
    .rejects.toMatchObject({ name: 'ProgramFailure', exitCode: 2 });
  await provider.dispose();
});

test('preserves bounded diagnostics when a streamed run is cancelled', async () => {
  const provider = await openNativeProgramProvider(options, signal);
  const cancellation = new AbortController();
  const reason = new Error('run cancelled');
  const execution = provider.run({
    ...request,
    args: ['-e', 'process.stderr.write("hi"); setInterval(() => {}, 1000)'],
    stderrOutput: () => cancellation.abort(reason),
  }, cancellation.signal);
  await expect(execution).rejects.toBe(reason);
  expect(execution.stderr).toBe('hi');
  await provider.dispose();
});

test('disposal stops active executions and prevents new launches', async () => {
  const provider = await openNativeProgramProvider(options, signal);
  const active = provider.run({ ...request, args: ['-e', 'setInterval(() => {}, 1000)'] }, signal);
  const stopped = expect(active).rejects.toThrow('Native program provider disposed');
  await provider.dispose();
  await stopped;
  await expect(provider.run(request, signal)).rejects.toThrow('Native program provider disposed');
});
