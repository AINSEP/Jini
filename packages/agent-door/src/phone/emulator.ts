import { execFile, type ChildProcess } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import type { CommandOptions, Run } from './exec.js';
import { PhoneError } from './port.js';

export interface Emulator {
  serial: string;
  stop(): void;
  exited: Promise<void>;
}

function unrefPipes(child: ChildProcess) {
  for (const pipe of [child.stdin, child.stdout, child.stderr]) {
    if (pipe && 'unref' in pipe && typeof pipe.unref === 'function') pipe.unref();
  }
}

async function waitForBoot(adb: (...args: string[]) => Promise<Buffer>, failed: Promise<never>, name: string) {
  await adb('wait-for-device');
  while ((await adb('shell', 'getprop', 'sys.boot_completed')).toString().trim() !== '1') {
    await Promise.race([delay(500), failed]);
  }
  if ((await adb('emu', 'avd', 'name')).toString().split(/\r?\n/)[0] !== name) {
    throw new PhoneError('unavailable', 'Another emulator claimed the requested port.');
  }
}

// The emulator stays alive after readiness. Bound startup separately from its idle lifetime.
// Retain the child handle so cleanup can never kill another user's emulator via a reused port.
export async function launchEmulator(options: CommandOptions, run: Run, name: string): Promise<Emulator> {
  const timeout = options.timeoutMs ?? 60_000;
  const serial = 'emulator-5554';
  const child = execFile(options.binaries?.emulator ?? 'emulator', ['-avd', name, '-port', '5554'],
    { maxBuffer: 16 * 1024 * 1024 });
  child.unref();
  unrefPipes(child);
  const kill = () => { child.kill('SIGKILL'); };
  const stop = () => {
    if (!child.kill('SIGTERM')) return;
    const fallback = setTimeout(kill, 5_000);
    child.once('close', () => clearTimeout(fallback));
  };
  const exited = new Promise<void>(resolve => child.once('close', () => resolve()));
  const failed = new Promise<never>((_, reject) => {
    child.once('error', error => reject('code' in error && error.code === 'ENOENT'
      ? new PhoneError('missing_binary', 'emulator is missing. Install Android Emulator in SDK Manager.')
      : new PhoneError('command_failed', 'Could not launch Android Emulator.')));
    child.once('exit', () => reject(new PhoneError('command_failed', 'Android Emulator stopped before startup.')));
  });
  const timer = setTimeout(kill, timeout);
  const deadline = Date.now() + timeout;
  process.once('exit', stop);
  try {
    const adb = (...args: string[]) => Promise.race([run('adb', '-s', serial, ...args), failed]);
    await waitForBoot(adb, failed, name);
    return { serial, stop, exited };
  } catch (error) {
    kill();
    if (Date.now() >= deadline) throw new PhoneError('timeout', 'Android Emulator startup timed out.');
    throw error;
  } finally {
    clearTimeout(timer);
    process.off('exit', stop);
  }
}
