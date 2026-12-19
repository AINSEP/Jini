import { createConsoleLogger } from '@jini-ai/core/primitives';
import { execFile, execFileSync } from 'node:child_process';
import { PhoneError } from './port.js';

const install = {
  emulator: 'Install Android Emulator in SDK Manager.',
  adb: 'Install Android SDK Platform-Tools.',
  xcrun: 'Install Xcode and select its developer directory.',
  maestro: 'Install Maestro CLI from https://docs.maestro.dev/getting-started/installing-maestro.',
};

export type Binary = keyof typeof install;
export interface CommandOptions {
  binaries?: Partial<Record<Binary, string>>;
  timeoutMs?: number;
}

export type Run = (binary: Binary, ...args: string[]) => Promise<Buffer>;

export function commands({ binaries = {}, timeoutMs = 20_000 }: CommandOptions) {
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 2_147_483_647) {
    throw new PhoneError('invalid_input', 'timeoutMs must be a positive timer duration.');
  }
  const options = { timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024, killSignal: 'SIGKILL' as const };
  const run: Run = (binary, ...args) => new Promise((resolve, reject) => {
    execFile(binaries[binary] ?? binary, args, { ...options, encoding: 'buffer' }, (error, stdout) => {
      if (!error) return resolve(stdout);
      // Child process errors include arguments (possibly private text or URLs).
      if (error.code === 'ENOENT') return reject(new PhoneError('missing_binary', binary + ' is missing. ' + install[binary]));
      if (error.killed) return reject(new PhoneError('timeout', binary + ' timed out.'));
      reject(new PhoneError('command_failed', binary + ' failed. Check device readiness and permissions.'));
    });
  });
  function shutdownSync(id: string) {
    try {
      execFileSync(binaries.xcrun ?? 'xcrun', ['simctl', 'shutdown', id], { ...options, stdio: 'ignore' });
    } catch {
      createConsoleLogger({ prefix: '[agent-door]' }).warn({ message: 'Could not shut down the simulator during process exit.' });
    }
  }
  return { run, shutdownSync };
}
