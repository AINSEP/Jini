import type { ProcessRequest, ProcessRunnerPort } from '../checks/ports.js';
import { addressInUse, ascendingPorts, tryPorts } from './port-attempts.js';
export { selectNodeRuntime } from './node-runtime.js';
export { sourceTreeStamp } from './source-tree-stamp.js';
export { createDevServerRetirement } from './server-retirement.js';
export { isPortFree, pickFreePort } from './free-port.js';
export { resolveBindHost, isLoopbackHost, DEFAULT_LOCAL_BIND_HOST } from './bind-host.js';
export { createPreviewPortPicker, PreviewPortExhaustedError } from './preview-port-picker.js';
export type { PreviewPortLease, PreviewPortPicker } from './preview-port-picker.js';

export interface EnvLoaderPort { load(args: { path: string }): void }
export interface EnvironmentFilesystemPort { exists(args: { path: string }): boolean }
export interface PortListener { pid: string; command: string }

/** Load the required environment-file path, if present. Loader errors propagate to the caller. */
export function loadRepoRootEnvFile({ environmentFile, fs, loader }: {
  environmentFile: string; fs: EnvironmentFilesystemPort; loader: EnvLoaderPort;
}, _optional: Record<string, never> = {}): boolean {
  if (!fs.exists({ path: environmentFile })) return false;
  loader.load({ path: environmentFile });
  return true;
}

/** Parse lsof's field format, dropping incomplete records. Does not spawn a process. */
export function parseLsofListeners({ stdout }: { stdout: string }, _optional: Record<string, never> = {}): PortListener[] {
  const found: PortListener[] = [];
  let pid: string | undefined;
  for (const line of stdout.replace(/\r\n/g, '\n').split('\n')) {
    if (line.startsWith('p')) {
      pid = line.slice(1);
      continue;
    }
    if (line.startsWith('c') && pid) {
      found.push({ pid, command: line.slice(1) });
      pid = undefined;
    }
  }
  return found;
}

/** Best-effort TCP-listener lookup. The host supplies the platform's listener executable/args. */
export async function listenersOn({ port, runner, listenerCommand }: {
  port: number; runner: ProcessRunnerPort;
  listenerCommand: (args: { port: number }) => ProcessRequest;
}, _optional: Record<string, never> = {}): Promise<PortListener[]> {
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new RangeError('port must be an integer from 1 to 65535');
  const request = listenerCommand({ port });
  try {
    const output = await runner.run(request);
    if (output.exitCode !== 0 || !output.stdout) return [];
    return parseLsofListeners({ stdout: output.stdout });
  } catch {
    return [];
  }
}

/** Minimal listener port; adapters may supply HTTP, HTTPS, or a deterministic socket double. */
export interface ServerListenerPort {
  once(event: 'error' | 'listening', handler: (...args: unknown[]) => void): unknown;
  off(event: 'error' | 'listening', handler: (...args: unknown[]) => void): unknown;
  listen(input: { port: number; host?: string }): unknown;
  address(): { port: number } | string | null;
}

function validListenRange(required: { port: number; attempts: number }): boolean {
  const { port, attempts } = required;
  const validAttempts = Number.isInteger(attempts) && attempts >= 1;
  const validPorts = Number.isInteger(port) && port >= 0 && port + attempts - 1 <= 65535;
  return validAttempts && validPorts;
}

/** One bind attempt; both one-shot handlers are removed however it ends, including a synchronous throw. */
function bindOnce(required: { server: ServerListenerPort; port: number }, optional: { host?: string | undefined }): Promise<void> {
  const { server, port } = required;
  return new Promise<void>((resolve, reject) => {
    const cleanup = () => { server.off('error', onError); server.off('listening', onListening); };
    const onError = (error: unknown) => { cleanup(); reject(error); };
    const onListening = () => { cleanup(); resolve(); };
    server.once('error', onError);
    server.once('listening', onListening);
    try { server.listen({ port, ...(optional.host === undefined ? {} : { host: optional.host }) }); }
    catch (error) { onError(error); }
  });
}

/** Bind once at `port`; the listener's reported port wins over the requested one (port 0, retries). */
async function bindAndReport(required: { server: ServerListenerPort; port: number }, optional: { host?: string | undefined }): Promise<number> {
  await bindOnce(required, optional);
  const address = required.server.address();
  return typeof address === 'object' && address !== null ? address.port : required.port;
}

/** Bind the actual listener, retaining it across boot. Only address collisions may try the next
 * port; explicit addresses use the default single attempt. No probe/release/bind race. */
export async function listenServer({ server, port }: { server: ServerListenerPort; port: number },
  { host, attempts = 1 }: { host?: string; attempts?: number } = {}): Promise<number> {
  if (!validListenRange({ port, attempts })) throw new RangeError('Invalid listener port or attempt range');
  const last = port + attempts - 1;
  const bound = await tryPorts({ ports: ascendingPorts(port, last),
    // The final attempt's error, whatever it is, propagates unchanged.
    isPortInUse: (error, candidate) => candidate !== last && addressInUse(error),
    start: (candidate) => bindAndReport({ server, port: candidate }, { host }) });
  if (bound.ok) return bound.value;
  throw bound.lastError;
}

/**
 * Boot-listener policy over {@link listenServer}: the host's one boot listener (HTTP or dev-TLS
 * HTTPS — the same `server` either way) bound to the operator's resolved bind host.
 *
 * `bindHost === undefined` omits `host` entirely, so Node keeps its own all-interfaces default
 * (`::`, or `0.0.0.0` without IPv6). Only the production start (`autoStartPort`) opts into
 * direct-bind retries; every other entry point gets one attempt, so a held port fails loudly instead
 * of two dev processes racing for it.
 */

/** Ports an auto-start boot tries, starting at the requested one, before giving up. */
const AUTO_START_PORT_ATTEMPTS = 20;

/**
 * Listens `server` on `port` (and `bindHost`, when set); resolves the port actually bound.
 *
 * @param required.bindHost - the host's resolved bind host (`undefined` = all interfaces).
 * @param optional.autoStartPort - true only for the production start: on EADDRINUSE try the next
 *   port, up to `AUTO_START_PORT_ATTEMPTS` ports in all.
 * @throws whatever `listenServer` rejects with (EADDRINUSE once the range is exhausted).
 * @complexity O(attempts) listen calls.
 */
export async function reserveBootListener(
  required: { server: ServerListenerPort; port: number; bindHost: string | undefined },
  optional: { autoStartPort?: boolean } = {},
): Promise<number> {
  const { server, port, bindHost } = required;
  return listenServer(
    { server, port },
    { ...(bindHost === undefined ? {} : { host: bindHost }), attempts: optional.autoStartPort ? AUTO_START_PORT_ATTEMPTS : 1 },
  );
}
