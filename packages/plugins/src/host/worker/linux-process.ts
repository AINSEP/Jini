import { createConsoleLogger } from '@jini-ai/core/primitives';
import { execFile } from 'node:child_process';
import { realpathSync, statSync } from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { decodeTier2Reply, type Tier2CallRunner, type Tier2Request } from './protocol.js';
import { TIER2_PROCESS_MAX_BYTES } from './process-entry.js';

const logger = createConsoleLogger({ prefix: '[jini:plugin-tier2]' });

export interface LinuxTier2ProcessOptions {
  /** An absolute path to the host's trusted Bubblewrap executable. */
  readonly bubblewrap: string;
  /** A staged directory containing the compiled host entry and its runtime dependencies. */
  readonly runtimeRoot: string;
  /** The compiled host entry, relative to runtimeRoot. */
  readonly workerEntry: string;
  /** Node 24 executable. Defaults to the host process executable. */
  readonly nodeExecutable?: string;
  /** Individual shared library files needed by the Node executable, at their system paths. */
  readonly libraries?: readonly string[];
  readonly timeoutMs?: number;
  readonly heapMiB?: number;
  readonly messageBytes?: number;
}

function canonicalPath(value: string): string {
  if (!isAbsolute(value)) throw new TypeError('Tier-2 sandbox paths must be absolute.');
  const target = realpathSync(value);
  // The mount table must never expose the host root.
  if (target === sep) throw new TypeError('Tier-2 sandbox mounts require a dedicated directory or file.');
  return target;
}

function relativeEntry(root: string, candidate: string): string {
  const entry = realpathSync(candidate);
  const suffix = relative(root, entry);
  // Resolving both paths first rejects links whose targets escape their registered directory.
  if (!suffix || suffix.split(sep)[0] === '..' || isAbsolute(suffix)) {
    throw new TypeError('Tier-2 sandbox entry must be inside its mounted directory.');
  }
  if (!statSync(entry).isFile()) throw new TypeError('Tier-2 sandbox entry must be a file.');
  return suffix;
}

function systemLibraryArgs(libraries: readonly string[]): string[] {
  return libraries.flatMap(destination => {
    // A system library mount has a fixed destination and can never hide the guest entry or policy.
    if (resolve(destination) !== destination || !/^\/(?:usr\/)?lib(?:32|64)?\//u.test(destination)) {
      throw new TypeError('Tier-2 sandbox library paths must be in system library directories.');
    }
    const source = canonicalPath(destination);
    if (!statSync(source).isFile()) throw new TypeError('Tier-2 sandbox libraries must be individual files.');
    return ['--ro-bind', source, destination];
  });
}

function locatePlugin(request: Tier2Request) {
  const { packageRoot, entryPath } = request.plugin;
  // Only the registered package can be staged. Inferring a mount from the entry can expose siblings.
  if (!packageRoot) throw new TypeError('Tier-2 sandbox requires a registered package directory.');
  const root = canonicalPath(packageRoot);
  const entry = entryPath.startsWith('file:') ? fileURLToPath(entryPath) : entryPath;
  if (!isAbsolute(entry)) throw new TypeError('Tier-2 sandbox entry path must be absolute.');
  const guestEntry = join('/plugin', relativeEntry(root, entry));
  return { root, request: { ...request, plugin: { ...request.plugin, entryPath: guestEntry, packageRoot: '/plugin' } } };
}

function checkedLimit(value: number, maximum: number): number {
  if (!Number.isSafeInteger(value) || value < 1 || value > maximum) {
    throw new RangeError('Invalid Tier-2 sandbox resource limit.');
  }
  return value;
}

/**
 * Creates an isolated Linux adapter for the existing Tier2CallRunner port.
 * The host stages its compiled entry and chooses when to use this runner.
 * Every invocation uses a new mount, network and PID namespace and has no thread-worker fallback.
 */
export function createLinuxTier2CallRunner(options: LinuxTier2ProcessOptions): Tier2CallRunner {
  if (process.platform !== 'linux') throw new Error('The Tier-2 process sandbox requires Linux.');
  const launcher = canonicalPath(options.bubblewrap);
  const node = canonicalPath(options.nodeExecutable ?? process.execPath);
  const runtime = canonicalPath(options.runtimeRoot);
  const entry = join('/runtime', relativeEntry(runtime, resolve(runtime, options.workerEntry)));
  const libraries = systemLibraryArgs(options.libraries ?? []);
  const timeout = checkedLimit(options.timeoutMs ?? 3000, 120_000);
  const heap = checkedLimit(options.heapMiB ?? 128, 4096);
  const maxBuffer = checkedLimit(options.messageBytes ?? 2 * 1024 * 1024, TIER2_PROCESS_MAX_BYTES);

  return async request => {
    const plugin = locatePlugin(request);
    const payload = JSON.stringify(plugin.request);
    // Reject oversize input before starting a process or writing into its pipe.
    if (Buffer.byteLength(payload) > maxBuffer) throw new Error('Tier-2 sandbox request exceeds the message limit.');
    const args = [
      '--unshare-all', '--unshare-user', '--disable-userns', '--new-session', '--die-with-parent', '--clearenv',
      '--cap-drop', 'ALL', '--ro-bind', runtime, '/runtime', '--ro-bind', node, '/node',
      '--ro-bind', plugin.root, '/plugin', ...libraries,
      '--remount-ro', '/', '--chdir', '/runtime', '--',
      '/node', '--permission', '--allow-fs-read=/runtime', '--allow-fs-read=/plugin',
      `--max-old-space-size=${heap}`, entry,
    ];
    return await runProcess({ launcher, args, payload, timeout, maxBuffer, kind: request.kind });
  };
}

function runProcess({ launcher, args, payload, timeout, maxBuffer, kind }: {
  launcher: string; args: string[]; payload: string; timeout: number; maxBuffer: number; kind: Tier2Request['kind'];
}): ReturnType<Tier2CallRunner> {
  return new Promise((resolveReply, reject) => {
    const child = execFile(launcher, args, { env: {}, cwd: '/', timeout, maxBuffer, killSignal: 'SIGKILL' }, (error, output) => {
      // Launcher diagnostics may contain host paths. Fail without surfacing its command or stderr.
      if (error) {
        reject(new Error('Tier-2 sandbox process failed or exceeded its resource limits.'));
        return;
      }
      try {
        resolveReply(decodeTier2Reply({ message: JSON.parse(output), expectedKind: kind }));
      } catch (replyError) {
        // The reply can quote plugin data, so only its class reaches the log.
        logger.warn({ message: 'A Tier-2 sandbox reply could not be read.' }, { error: replyError });
        reject(new Error('Invalid Tier-2 sandbox reply.'));
      }
    });
    // An early launcher exit can close its pipe before the request is written. The callback owns the failure.
    child.stdin?.on('error', () => {});
    child.stdin?.end(payload);
  });
}
