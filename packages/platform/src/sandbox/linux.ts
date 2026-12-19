import { realpath } from 'node:fs/promises';
import { posix } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SandboxUnavailable, type Launch, type Sandbox, type SandboxOptions, type SandboxScope } from './contracts.js';
import { ProgramFailure, runProgram, type ProgramRequest } from '../process/bounded.js';
import { resolveStagingScope } from './staging-scope.js';

export type ProbeProcess = (request: ProgramRequest) => Promise<string>;
export interface LinuxSandboxOptions extends SandboxOptions {
  /** Trusted x86-64 helper built from lockdownSource. */
  helper?: string;
  /** Absolute path of the trusted Bubblewrap executable. */
  launcher?: string;
  probeProcess?: ProbeProcess;
}

type LinuxTools = { launcher: string; helper: string };
const { isAbsolute, join, relative } = posix;

const defaultLauncher = '/usr/bin/bwrap';
export const lockdownSource = fileURLToPath(new URL('../../sandbox-assets/lockdown.c', import.meta.url));
const inside = '/sandbox-lockdown';
const marker = 'sandbox-probe-confined';
const runtime = [
  '/lib/x86_64-linux-gnu', '/usr/lib/x86_64-linux-gnu', '/lib64/ld-linux-x86-64.so.2',
  '/usr/lib/locale', '/usr/share/locale', '/usr/share/fonts', '/etc/fonts', '/usr/share/zoneinfo', '/etc/localtime',
].flatMap(path => ['--ro-bind-try', path, path]);

function bubblewrap(engine: Launch, mounts: string[], writable: readonly string[], tools: LinuxTools): Launch {
  return {
    command: tools.launcher,
    args: [
      '--unshare-all', '--unshare-user', '--new-session', '--die-with-parent',
      '--cap-drop', 'ALL', '--cap-add', 'CAP_SYS_ADMIN', '--cap-add', 'CAP_SETPCAP',
      ...runtime, '--ro-bind', tools.helper, inside, ...mounts, '--remount-ro', '/',
      '--', inside, ...writable, '--', engine.command, ...engine.args,
    ],
  };
}

/** Exercise the actual privilege drop, exec handshake and second-exec denial. */
async function probe(run: ProbeProcess, tools: LinuxTools): Promise<string | undefined> {
  try {
    const output = await run({
      ...bubblewrap({ command: inside, args: ['--probe'] }, [], [], tools),
      cwd: '/', signal: new AbortController().signal, timeout: 5000, label: 'Bubblewrap probe',
      maxStdout: 1024, refuses: () => false,
      messages: { timeout: 'the probe timed out', overflow: 'the probe printed too much output', refused: 'the probe command failed' },
    });
    return output === marker ? undefined : 'the probe did not confirm filesystem isolation.';
  } catch (error) {
    return probeFailure(error, tools.launcher);
  }
}

function probeFailure(error: unknown, launcher: string): string {
  if ((error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT') return 'bwrap was not found at ' + launcher + '.';
  if ((error as NodeJS.ErrnoException | undefined)?.code === 'EACCES') return 'bwrap could not be executed (permission denied).';
  if (error instanceof ProgramFailure) {
    if (/namespace/i.test(error.stderr)) return 'namespace creation failed: ' + error.stderr.trim();
    return error.stderr.trim() || error.message;
  }
  return error instanceof Error ? error.message : 'the probe could not start.';
}

async function engineMount(program: string, options: LinuxSandboxOptions) {
  if (!options.install || options.programFileOnly) return { source: program, target: '/engine/program', command: '/engine/program' };
  const source = await realpath(options.install);
  const offset = relative(source, program);
  // Reject the install root itself and paths that resolve outside it.
  const outsideInstall = offset === '..' || offset.startsWith('../') || isAbsolute(offset);
  if (source === '/' || !offset || outsideInstall) throw new SandboxUnavailable('Invalid program installation.');
  return { source, target: '/engine', command: join('/engine', offset) };
}

function jobMounts({ staging, writable }: SandboxScope): string[] {
  if (!staging) return [];
  if (/^\/(engine|sandbox-lockdown|usr|lib64|lib|etc|dev|proc)(\/|$)/.test(staging)) {
    throw new SandboxUnavailable('The staging folder overlaps a sandbox runtime path.');
  }
  const reads = writable.includes(staging) ? [] : ['--ro-bind', staging, staging];
  return [...reads, ...writable.flatMap(path => ['--bind', path, path])];
}

async function wrap(launch: Launch, scope: SandboxScope, options: LinuxSandboxOptions, tools: LinuxTools): Promise<Launch> {
  // Bubblewrap must resolve the host executable before mounting it into the namespace.
  if (!isAbsolute(launch.command)) throw new SandboxUnavailable('The program path must be absolute.');
  const program = await realpath(launch.command);
  const engine = await engineMount(program, options);
  const mounts = ['--ro-bind', engine.source, engine.target, ...jobMounts(scope)];
  return bubblewrap({ ...launch, command: engine.command }, mounts, scope.writable, tools);
}

function setupFailure(error: unknown, launcher: string) {
  if (error instanceof ProgramFailure) return /^(bwrap|sandbox-lockdown):/m.test(error.stderr);
  return (error as NodeJS.ErrnoException | undefined)?.syscall === 'spawn ' + launcher;
}

export function linuxSandbox(options: LinuxSandboxOptions = {}): Sandbox {
  const launcher = options.launcher ?? defaultLauncher;
  const unavailable = (reason: string) => new SandboxUnavailable(
    (options.label ?? 'The program') + ' requires a Linux sandbox. Bubblewrap probe: ' + reason);
  const ready = async () => {
    const { helper } = options;
    // A caller supplies a compiled trusted helper. Never invoke a compiler at launch time.
    if (!helper || !isAbsolute(helper) || !isAbsolute(launcher)) throw unavailable('absolute launcher and lockdown helper paths are required.');
    const tools = { helper, launcher };
    const reason = await probe(options.probeProcess ?? runProgram, tools);
    if (reason !== undefined) throw unavailable(reason);
    return tools;
  };
  return {
    async ready() { await ready(); },
    async wrap(launch, scope) {
      const resolved = await resolveStagingScope({ ...scope, work: options.work });
      const tools = await ready();
      try { return await wrap(launch, resolved, options, tools); }
      catch (error) {
        if (error instanceof SandboxUnavailable) throw error;
        throw unavailable('the program mount could not be resolved.');
      }
    },
    refusal: error => setupFailure(error, launcher) ? unavailable(probeFailure(error, launcher)) : undefined,
  };
}
