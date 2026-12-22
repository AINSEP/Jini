import { isNonArrayRecord as isRecord } from '@jini-ai/core/records';
import type { ChildProcess } from 'node:child_process';
import { createInterface, type Interface } from 'node:readline';
import { dropBrokenStart, redactSecrets } from '@jini-ai/core/redaction';
import type { ProcessSpawnPort } from '../ports/process.js';
import { buildAgentEnv } from './agent-env.js';
import { errorMessageOf } from '@jini-ai/core/primitives';

export interface McpBridgeProbeResult {
  readonly ok: boolean;
  readonly exitCode: number | null;
  readonly signal: string | null;
  readonly stderrTail: string;
  readonly elapsedMs: number;
}

/** The probe as the executor calls it: the host's `spawn` and env are already bound. */
export type McpBridgeProbe = (required: { readonly entry: McpBridgeProbeEntry }) => Promise<McpBridgeProbeResult>;

/** The bridge command to initialize: its argv and the env entries it adds to the baseline. */
export interface McpBridgeProbeEntry {
  readonly command: string;
  readonly args: readonly string[];
  readonly env?: Readonly<Record<string, string>>;
}

const STDERR_TAIL_BYTES = 2000;
/** Larger than the output, so a secret the output cut goes through is still whole when it is masked. */
const STDERR_BUFFER_BYTES = 16_384;

/** The last STDERR_TAIL_BYTES bytes of `text`, without the word the cut broke. */
function outputTail(text: string): string {
  const bytes = Buffer.from(text);
  if (bytes.length <= STDERR_TAIL_BYTES) return text;
  const from = bytes.length - STDERR_TAIL_BYTES;
  const tail = bytes.subarray(from).toString('utf8');
  return /\s/.test(String.fromCharCode(bytes[from - 1]!)) ? tail.trimStart() : dropBrokenStart({ text: tail });
}

/** Bounded stderr tail: a rolling buffer, redacted when read and only then cut to the output size. */
function createStderrTail(readExactSecrets: () => readonly string[] | undefined): { append: (chunk: Buffer | string) => void; text: () => string } {
  let stderr = Buffer.alloc(0);
  let dropped = false;
  return {
    append: (chunk) => {
      const joined = Buffer.concat([stderr, Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)]);
      dropped ||= joined.length > STDERR_BUFFER_BYTES;
      stderr = joined.subarray(-STDERR_BUFFER_BYTES);
    },
    text: () => {
      const exactSecrets = readExactSecrets();
      // Unreadable secrets: nothing of the child's text can be checked, so none of it is returned.
      if (exactSecrets === undefined) return '';
      const raw = stderr.toString('utf8');
      const redacted = redactSecrets({ input: dropped ? dropBrokenStart({ text: raw }) : raw }, {
        exactSecrets,
        extraPatterns: [{ name: 'daemon_token', regex: /JINI_DAEMON_TOKEN\s*=\s*\S+/gi }],
      }).trim();
      return outputTail(redacted);
    },
  };
}

/** Resolve on the first stdout line that is the initialize (id 1) result. */
function watchInitializeReply(lines: Interface, onReply: () => void): void {
  lines.on('line', (line) => {
    try {
      const reply: { value: unknown } = { value: JSON.parse(line) };
      if (isRecord(reply) && reply.value.id === 1 && Object.hasOwn(reply.value, 'result')) onReply();
    } catch {
      // Startup chatter is not an initialize response; keep waiting for the matching reply.
    }
  });
}

/** Always reap the probe child; cleanup failures never replace the probe's own diagnostic. */
function reapProbe({ timer, lines, child }: {
  readonly timer: ReturnType<typeof setTimeout> | undefined; readonly lines: Interface | undefined; readonly child: ChildProcess | undefined;
}): void {
  clearTimeout(timer);
  lines?.close();
  try {
    child?.kill('SIGKILL');
  } catch {
    // A process already gone or refusing cleanup must not discard the original probe diagnostic.
  }
}

/** Initialize a disposable bridge without a run credential; always reap it after the bounded probe.
 * Spawn/errors/exits/timeouts return diagnostics rather than rejecting. Stderr is redacted, then cut to
 * its last 2000 bytes. `readExactSecrets` adds the host's own values to the patterns; when it answers
 * `undefined` (the host's read failed) `stderrTail` is empty.
 * @complexity O(n) in received bytes; stderr storage is bounded independently of child output.
 */
export async function probeMcpBridge(
  { entry, spawn, hostEnv }: { readonly entry: McpBridgeProbeEntry; readonly spawn: ProcessSpawnPort; readonly hostEnv: Readonly<Record<string, string | undefined>> },
  { baseEnv = buildAgentEnv({ hostEnv }), timeoutMs = 15_000, now = Date.now, readExactSecrets = () => [] }: {
    readonly readExactSecrets?: () => readonly string[] | undefined;
    readonly baseEnv?: Readonly<Record<string, string>>;
    readonly timeoutMs?: number;
    readonly now?: () => number;
  } = {},
): Promise<McpBridgeProbeResult> {
  const startedAt = now();
  const env: Record<string, string> = { ...baseEnv, ...entry.env, JINI_RUN_ID: 'bridge-probe' };
  // Initialize needs no callback: never delegate a real run's authority to this diagnostic child.
  delete env.JINI_DAEMON_TOKEN;
  let child: ChildProcess | undefined;
  let lines: Interface | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stderr = createStderrTail(readExactSecrets);
  const result = (ok: boolean, exitCode: number | null = null, signal: string | null = null): McpBridgeProbeResult => ({
    ok, exitCode, signal, stderrTail: stderr.text(), elapsedMs: now() - startedAt,
  });
  let outcome: McpBridgeProbeResult;
  try {
    child = spawn({ command: entry.command, args: entry.args }, { env, stdio: 'pipe' });
    const bridge = child;
    lines = bridge.stdout ? createInterface({ input: bridge.stdout, crlfDelay: Infinity }) : undefined;
    const reader = lines;
    outcome = await new Promise<McpBridgeProbeResult>((resolve) => {
      const fail = (error: unknown): void => {
        stderr.append(`\n${errorMessageOf({ error: error })}`);
        resolve(result(false));
      };
      timer = setTimeout(() => resolve(result(false)), timeoutMs);
      bridge.once('error', fail);
      bridge.once('exit', (code, signal) => resolve(result(false, code, signal)));
      bridge.once('close', (code, signal) => resolve(result(false, code, signal)));
      bridge.stderr?.on('data', stderr.append);
      bridge.stdin?.once('error', fail);
      reader?.once('error', fail);
      if (reader) watchInitializeReply(reader, () => resolve(result(true)));
      bridge.stdin?.end(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {
        protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'jini-bridge-probe', version: '0' },
      } })}\n`);
    });
  } catch (error) {
    stderr.append(`\n${errorMessageOf({ error: error })}`);
    outcome = result(false);
  } finally {
    reapProbe({ timer, lines, child });
  }
  return outcome;
}
