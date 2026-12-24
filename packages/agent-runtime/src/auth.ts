/**
 * @module auth
 *
 * Agent auth/service-failure classification: probing whether an installed
 * agent CLI is authenticated, and text-based classification of a CLI's raw
 * error output into auth/rate-limit/upstream failure classes.
 *
 * Ported from OD's `apps/daemon/src/runtimes/auth.ts` with one
 * de-branding change: the five guidance-text functions
 * (`cursorAuthGuidance`, `deepseekAuthGuidance`, `antigravityAuthGuidance`,
 * `antigravityQuotaGuidance`, `reasonixAuthGuidance`, `claudeAuthGuidance`)
 * and `genericAuthGuidance` took an implicit product name baked into nine
 * literal strings (e.g. "expose CURSOR_API_KEY in the <product>'s process
 * environment" — see `archived provenance ledger` for the exact original text). Each
 * now takes an optional `hostName`
 * parameter (default `'the host application'`) so the guidance text is
 * product-neutral by default and a consumer can substitute its own name.
 * `classifyAgentAuthFailure`/`probeAgentAuthStatus` thread `hostName`
 * through to whichever guidance function they call. See `archived provenance ledger`.
 */
import { fromChildExit, keepTextEnd } from '@jini-ai/core/redaction';
import { execAgentFile } from './invocation.js';
import type { AgentServiceFailureCode, RuntimeAgentDef, RuntimeEnv } from '@jini-ai/core/contracts/agents';

import { DEFAULT_HOST_NAME } from './auth-common.js';
import { claudeAuthProfile } from './defs/claude/auth.js';
import { codexAuthProfile } from './defs/codex/auth.js';
import { cursorAuthProfile } from './defs/cursor-agent/auth.js';
import { deepseekAuthProfile } from './defs/deepseek/auth.js';
import { antigravityAuthProfile } from './defs/antigravity/auth.js';
import { reasonixAuthProfile } from './defs/reasonix/auth.js';

export { claudeAuthGuidance, isClaudeAuthFailureText } from './defs/claude/auth.js';
export { cursorAuthGuidance, isCursorAuthFailureText } from './defs/cursor-agent/auth.js';
export { deepseekAuthGuidance, isDeepSeekAuthFailureText } from './defs/deepseek/auth.js';
export { antigravityAuthGuidance, antigravityQuotaGuidance, isAntigravityAuthFailureText } from './defs/antigravity/auth.js';
export { reasonixAuthGuidance, isReasonixAuthFailureText } from './defs/reasonix/auth.js';


export type AgentAuthProbeResult = {
  status: 'ok' | 'missing' | 'unknown';
  message?: string;
  // Output captured from the probe child process. Exposed so callers like
  // a connection-test layer can fold the probe's own stderr/exit context
  // into their structured diagnostics — the probe runs before a smoke
  // spawn, so without this the diagnostics block would otherwise drop the
  // probe output entirely.
  stdoutTail?: string;
  stderrTail?: string;
  exitCode?: number | null;
  signal?: string | null;
};

type TailoredAuthClassifier = {
  isFailure?: (requiredArgs: { text: string }) => boolean;
  guidance?: (requiredArgs: { hostName: string }) => string;
  apiKeyEnv?: readonly string[];
};

// Agents that ship a bespoke auth-failure classifier + tailored sign-in hint.
// Map (not an object literal) so an arbitrary agent id can never hit a
// prototype key. Codex also declares credentials that satisfy its probe.
const TAILORED_AUTH_CLASSIFIERS: ReadonlyMap<string, TailoredAuthClassifier> = new Map<string, TailoredAuthClassifier>([
  ['claude', claudeAuthProfile],
  ['codex', codexAuthProfile],
  ['cursor-agent', cursorAuthProfile],
  ['deepseek', deepseekAuthProfile],
  ['antigravity', antigravityAuthProfile],
  ['reasonix', reasonixAuthProfile],
]);

export function classifyAgentAuthFailure({ agentId, text }: { agentId: string; text: string }, { hostName = DEFAULT_HOST_NAME }: { hostName?: string } = {}
): AgentAuthProbeResult | null {
  const classifier = TAILORED_AUTH_CLASSIFIERS.get(agentId);
  if (!classifier?.isFailure?.({ text: text }) || !classifier.guidance) return null;
  return { status: 'missing', message: classifier.guidance({ hostName: hostName }) };
}


// A bare HTTP status number (`500`, `429`, …) is too noisy to trust on its own
// — agent stderr is full of unrelated numbers (`line 500`, `read 502 bytes`,
// `took 503ms`, `exit code 401`, `process exited with code 429`). Only treat a
// status number as a signal when it carries explicit HTTP-status context
// (`HTTP 500`, `status 429`, `status code 401`, `error code 502`,
// `server error 503`, or a punctuation-bound `code: 401`). Crucially `code`
// alone is NOT enough — that would still match process-exit lines like `exit
// code 401`; it only counts when qualified (status/error/response code) or
// immediately followed by `:`/`=`/`#`.
const STATUS_CTX =
  '(?:' +
  '\\bhttp(?:[ /]?\\d(?:\\.\\d)?)?\\b' + // HTTP, HTTP/1.1
  '|\\b(?:status|error|response)(?:[ _-]?code)?\\b' + // status / status code / error code / response code
  '|\\bcode(?=\\s*[:=#])' + // code: 401 / code=429  (NOT "exit code 401")
  '|\\b(?:server|http)[ _-]?error\\b' + // server error / http error
  ')[\\s:=#-]*';

// Authentication / authorization: a missing, invalid, or expired credential.
const AGENT_AUTH_FAILURE_RE = new RegExp(
  `(\\b(unauthor(?:ized|ised)|invalid[ _-]?(?:api[ _-]?)?key|incorrect api key|x-api-key|not (?:authenticated|logged[ _-]?in)|please (?:sign|log)[ _-]?in|oauth token (?:has )?expired|session expired|credentials? (?:are )?(?:missing|invalid|required))\\b|\\/login\\b|${STATUS_CTX}401\\b)`,
  'i',
);

// The bare word also appears in ordinary text ("uses OAuth authentication"), so it decides only
// when the output names no rate-limit, upstream or forbidden (403) failure.
const AGENT_AUTH_WORD_RE = /\bauthenticat(?:e|ed|ion)\b/i;

// A 403 means the server refused this request, not that the user is signed out. An explicit
// sign-in phrase beside it still wins.
const AGENT_FORBIDDEN_RE = new RegExp(`(\\b403 forbidden\\b|${STATUS_CTX}403\\b)`, 'i');

// Quota / rate limit / billing balance — the wall a hosted gateway avoids.
// Keep provider quota and plan wording distinct from local disk and context limits.
const AGENT_RATE_FAILURE_RE = new RegExp(
  String.raw`\b(?:rate[ _-]?limit|too many requests|(?<!\bdisk[ \t]+)quota|insufficient[ _-]?(?:quota|balance|credit|funds)|credit balance is too low|exceeded your current quota)\b` +
  String.raw`|\b(?:usage[ _-]limit(?:[ _-]reached)?|session limit|(?<!\b(?:context|recursion)[ \t]+)limit reached|billing (?:hard )?limit|exhausted your weekly allowance)\b` +
  `|${STATUS_CTX}429\\b`,
  'i',
);

// A spent plan limit, as CLIs word it: "You've hit your limit", "hit your 5-hour limit",
// "reached your weekly limit". The words after "limit" are restricted so that ordinary text
// ("hit your limit switch") does not match; punctuation and the end of a line always pass.
// A context or recursion limit is not a plan limit.
const AGENT_SPENT_LIMIT_RE =
  /\b(?:hit|reached)[ \t]+your[ \t]+(?:(?!(?:context|recursion)\b)[\w-]+[ \t]+){0,2}limit\b(?!-)(?![ \t]+(?!(?:resets?|for|on|until|today|and|so|in|at|please|try)\b)\w)/i;

// Upstream model/provider problems: overloaded, 5xx, temporarily unavailable.
const AGENT_UPSTREAM_FAILURE_RE = new RegExp(
  `(\\b(overloaded(?:_error)?|service (?:is )?(?:temporarily )?unavailable|bad gateway|gateway timeout|internal server error|upstream (?:error|unavailable)|provider (?:error|unavailable)|temporarily unavailable|model is currently overloaded|5xx)\\b|${STATUS_CTX}5\\d\\d\\b|\\b5\\d\\d\\s+(?:bad gateway|service unavailable|internal server error|gateway timeout))`,
  'i',
);

// Returns the model-service failure class implied by an agent's combined
// stdout/stderr/error text, or null when the text looks like an ordinary
// process failure. Auth is checked before rate/upstream so a `401` is never
// misread as a `5xx`. Pure text match — no agent-specific assumptions — so it
// applies uniformly to any CLI agent.
export function classifyAgentServiceFailure({ text }: { text: string }, _optional: Record<string, never> = {}): AgentServiceFailureCode | null {
  const value = String(text || '');
  if (!value.trim()) return null;
  if (AGENT_AUTH_FAILURE_RE.test(value)) return 'AGENT_AUTH_REQUIRED';
  if (AGENT_RATE_FAILURE_RE.test(value) || AGENT_SPENT_LIMIT_RE.test(value)) return 'RATE_LIMITED';
  if (AGENT_UPSTREAM_FAILURE_RE.test(value)) return 'UPSTREAM_UNAVAILABLE';
  if (AGENT_AUTH_WORD_RE.test(value) && !AGENT_FORBIDDEN_RE.test(value)) return 'AGENT_AUTH_REQUIRED';
  return null;
}

// Tail length matches a smoke-test sink so the diagnostics block stays
// compact when it folds probe output back into its overrides.
const PROBE_TAIL_BYTES = 400;

// Both real call sites (`withProbeTails`, immediately below) already hold a
// `string` — `probeAgentAuthStatus` normalizes `stdout`/`stderr` to `''` via
// `stringOrEmpty` before either ever reaches here
// — so a `value: unknown` parameter plus a runtime `typeof` guard was dead
// code for every real caller. Narrowed to `string` to remove the
// unreachable branch instead of padding a test around it.
function tailString(value: string): string | undefined {
  const redacted = fromChildExit({ stderrTail: value }).stderrTail;
  return redacted === undefined ? undefined : keepTextEnd({ text: redacted, max: PROBE_TAIL_BYTES });
}

function withProbeTails(base: AgentAuthProbeResult, stdoutText: string, stderrText: string): AgentAuthProbeResult {
  const result: AgentAuthProbeResult = { ...base };
  const stdoutTail = tailString(stdoutText);
  const stderrTail = tailString(stderrText);
  if (stdoutTail) result.stdoutTail = stdoutTail;
  if (stderrTail) result.stderrTail = stderrTail;
  return result;
}

// Default generic sign-in hint for adapters that declare an `authProbe` but
// ship no tailored guidance (cursor / deepseek / antigravity / reasonix each
// have their own via `classifyAgentAuthFailure`). Kept agent-agnostic so a
// newly-onboarded CLI gets an actionable banner the moment it opts into auth
// probing, without bespoke copy.
function genericAuthGuidance(agentName: string, hostName: string): string {
  return `${agentName} appears to be installed but is not authenticated. Sign in with the CLI in a terminal, then rescan. If ${hostName} was launched outside an interactive shell, your shell rc files (e.g. ~/.zshrc) may not be loaded into its environment.`;
}

// Agents that ship a bespoke auth-failure classifier + tailored sign-in hint
// via `classifyAgentAuthFailure` (`TAILORED_AUTH_CLASSIFIERS`). For these, a null result is authoritative
// ("authenticated"); we must NOT second-guess it with the broad generic
// regex (e.g. cursor-agent's healthy `status` output mentions "login" in
// ways the generic matcher would misread). The generic classifier is only a
// fallback for adapters with no tailored classifier of their own.
// (The tailored set is the entries with `isFailure` in `TAILORED_AUTH_CLASSIFIERS`,
// so the classifier and the fallback decision cannot drift apart.)

function hasNonEmptyEnv(env: RuntimeEnv, keys: readonly string[]): boolean {
  return keys.some((key) => {
    const value = env[key];
    return typeof value === 'string' && value.trim().length > 0;
  });
}

function hasProbeSatisfyingApiKey(def: Pick<RuntimeAgentDef, 'id'>, env: RuntimeEnv): boolean {
  return hasNonEmptyEnv(env, TAILORED_AUTH_CLASSIFIERS.get(def.id)?.apiKeyEnv ?? []);
}

// Classify an auth-probe's combined output into a missing-auth result, or
// null when the output does not look like an auth failure. Agents with a
// tailored classifier use only that (null === authenticated); every other
// adapter that opts into probing falls back to the generic, agent-agnostic
// HTTP/text classifier so it still gets a usable signal without bespoke
// regexes.
function classifyProbedAuthFailure(
  def: Pick<RuntimeAgentDef, 'id' | 'name'>,
  text: string,
  hostName: string,
): AgentAuthProbeResult | null {
  if (TAILORED_AUTH_CLASSIFIERS.get(def.id)?.isFailure) {
    return classifyAgentAuthFailure({ agentId: def.id, text: text }, { hostName: hostName });
  }
  if (classifyAgentServiceFailure({ text: text }) === 'AGENT_AUTH_REQUIRED') {
    return { status: 'missing', message: genericAuthGuidance(def.name || def.id, hostName) };
  }
  return null;
}

type AuthProbeDef = Pick<RuntimeAgentDef, 'id' | 'name' | 'authProbe'>;
export type ClassifyAuthProbe = (input: {
  agentId: string;
  stdout: string;
  stderr: string;
  exitCode: number;
}) => Pick<AgentAuthProbeResult, 'status' | 'message'> | null;

export interface AuthOnlyDiscoveryOptions {
  /** Spawn the executable directly, including on Windows where batch shims normally use cmd.exe. */
  direct?: boolean;
  /** Override the adapter's auth probe timeout (5 seconds when the adapter has no override). */
  timeoutMs?: number;
  /** Signal sent when the probe times out. Defaults to SIGKILL. */
  killSignal?: NodeJS.Signals;
  /** Maximum captured bytes per stream for the auth probe. Defaults to 1 MiB. */
  maxBuffer?: number;
  /** Treat failures without a numeric exit code as unknown, even if partial output looks unauthenticated. */
  unknownOnNoExitCode?: boolean;
  /** Override the auth probe arguments for an agent, including agents without a built-in probe. */
  argsByAgent?: Readonly<Record<string, readonly string[]>>;
  /** Classify bounded output from a numeric exit. Return null to use the built-in classification. */
  classify?: ClassifyAuthProbe;
}

type AuthProbeOptions = Pick<AuthOnlyDiscoveryOptions, 'direct' | 'timeoutMs' | 'killSignal' | 'maxBuffer' | 'unknownOnNoExitCode'> & {
  hostName?: string;
  args?: readonly string[] | undefined;
  classify?: ClassifyAuthProbe | undefined;
  signal?: AbortSignal | undefined;
};

type AuthProbeSpec = NonNullable<RuntimeAgentDef['authProbe']>;

function stringOrEmpty(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

// Classify the probe's combined output and, on a missing-auth result, attach
// the exit context and the stdout/stderr tails.
function probedFailureWithContext(
  { def, output, stdoutText, stderrText, exitCode, signal }: { def: AuthProbeDef; output: string; stdoutText: string; stderrText: string; exitCode: number | null; signal: string | null },
  { hostName, unknownOnNoExitCode }: { hostName: string; unknownOnNoExitCode?: boolean | undefined },
): AgentAuthProbeResult | null {
  // Without a numeric exit the output could be partial, so let hosts opt out of inferring missing credentials.
  if (unknownOnNoExitCode && exitCode === null) return null;
  const failure = classifyProbedAuthFailure(def, output, hostName);
  if (!failure) return null;
  return withProbeTails({ ...failure, exitCode, signal }, stdoutText, stderrText);
}

async function runAuthProbe(
  { probe, resolvedBin, env }: { probe: AuthProbeSpec; resolvedBin: string; env: RuntimeEnv },
  { signal, direct = false, timeoutMs = probe.timeoutMs ?? 5000, killSignal = 'SIGKILL', maxBuffer = 1024 * 1024 }: AuthProbeOptions,
) {
  return execAgentFile({ command: resolvedBin, args: probe.args }, { direct, options: {
    env: env as NodeJS.ProcessEnv,
    timeout: timeoutMs,
    killSignal,
    maxBuffer,
    ...(signal && { signal }),
  } });
}

function probeSuccessResult(
  def: AuthProbeDef, { stdout, stderr }: { stdout: unknown; stderr: unknown },
  { hostName, classify }: { hostName: string; classify?: ClassifyAuthProbe | undefined },
): AgentAuthProbeResult {
  const stdoutText = stringOrEmpty(stdout);
  const stderrText = stringOrEmpty(stderr);
  // A custom classifier can inspect successful output before applying default auth heuristics.
  const custom = classify?.({ agentId: def.id, stdout: stdoutText, stderr: stderrText, exitCode: 0 });
  if (custom) return custom;
  const output = `${stdoutText}\n${stderrText}`;
  return probedFailureWithContext({ def, output, stdoutText, stderrText, exitCode: 0, signal: null }, { hostName }) ?? { status: 'ok' };
}

function probeRejectionResult(
  { def, probe, error }: { def: AuthProbeDef; probe: AuthProbeSpec; error: unknown },
  { hostName, classify, unknownOnNoExitCode }: { hostName: string; classify?: ClassifyAuthProbe | undefined; unknownOnNoExitCode?: boolean | undefined },
): AgentAuthProbeResult {
  const err = error as NodeJS.ErrnoException & {
    stdout?: unknown;
    stderr?: unknown;
    code?: string | number;
    signal?: string;
  };
  const stdoutText = stringOrEmpty(err.stdout);
  const stderrText = stringOrEmpty(err.stderr);
  const output = [err.message, stdoutText, stderrText].join('\n');
  // util.promisify(execFile) attaches `code` and `signal` to the
  // rejection error. `code` may be a number (real non-zero exit) or a
  // Node ErrnoException string ("ENOENT"); only the numeric form is
  // meaningful as an exit code.
  const exitCode = typeof err.code === 'number' ? err.code : null;
  const signal = typeof err.signal === 'string' ? err.signal : null;
  // An OS error, timeout or buffer overflow does not supply a complete auth response.
  if (exitCode !== null && signal === null) {
    const custom = classify?.({ agentId: def.id, stdout: stdoutText, stderr: stderrText, exitCode });
    if (custom) return custom;
  }
  const failure = probedFailureWithContext({ def, output, stdoutText, stderrText, exitCode, signal }, { hostName, unknownOnNoExitCode });
  if (failure) return failure;
  return withProbeTails(
    {
      status: 'unknown',
      message: `${def.name || def.id} authentication status could not be verified with \`${def.id} ${probe.args.join(' ')}\`.`,
      exitCode,
      signal,
    },
    stdoutText,
    stderrText,
  );
}

// Without host-supplied argv:
//
// Run an adapter's declared authentication probe (a cheap, side-effect-free
// status/whoami command) and classify the result. Returns null when the
// adapter declares no `authProbe` — those agents are never actively probed;
// their auth status is inferred only from a real chat failure's error text.
export async function probeAgentAuthStatus(
  { def, resolvedBin, env }: { def: AuthProbeDef; resolvedBin: string; env: RuntimeEnv },
  { hostName = DEFAULT_HOST_NAME, args, classify, unknownOnNoExitCode, ...processOptions }: AuthProbeOptions = {},
): Promise<AgentAuthProbeResult | null> {
  const probe = args ? { ...def.authProbe, args: [...args] } : def.authProbe;
  if (!probe) return null;
  // Explicit probes must collect evidence even when an environment key is present.
  if (!args && !classify && hasProbeSatisfyingApiKey(def, env)) return { status: 'ok' };
  const resultOptions = { hostName, classify, unknownOnNoExitCode };
  return runAuthProbe({ probe, resolvedBin, env }, processOptions).then(
    output => probeSuccessResult(def, output, resultOptions),
    error => probeRejectionResult({ def, probe, error }, resultOptions),
  );
}
