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
import { execAgentFile } from './invocation.js';
import type { AgentServiceFailureCode, RuntimeAgentDef, RuntimeEnv } from '@jini-ai/core/contracts/agents';

import { DEFAULT_HOST_NAME } from './auth-common.js';
import { claudeAuthProfile } from './defs/claude/auth.js';
import { codexAuthProfile } from './defs/codex/auth.js';
import { cursorAuthProfile } from './defs/cursor-agent/auth.js';
import { deepseekAuthProfile } from './defs/deepseek/auth.js';
import { antigravityAuthProfile } from './defs/antigravity/auth.js';
import { reasonixAuthProfile } from './defs/reasonix/auth.js';

export type AgentAuthProbeResult = {
  status: 'ok' | 'missing' | 'unknown';
  message?: string;
  // Bounded stderr context used by detection diagnostics.
  stderrTail?: string;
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
  `(\\b(unauthor(?:ized|ised)|authenticat(?:e|ed|ion)|invalid[ _-]?(?:api[ _-]?)?key|incorrect api key|x-api-key|not (?:authenticated|logged[ _-]?in)|please (?:sign|log)[ _-]?in|oauth token (?:has )?expired|session expired|credentials? (?:are )?(?:missing|invalid|required))\\b|\\/login\\b|${STATUS_CTX}401\\b)`,
  'i',
);

// Quota / rate limit / billing balance — the wall a hosted gateway avoids.
const AGENT_RATE_FAILURE_RE = new RegExp(
  `(\\b(rate[ _-]?limit|too many requests|quota|insufficient[ _-]?(?:quota|balance|credit|funds)|credit balance is too low|exceeded your current quota|usage limit|session limit|limit reached|billing (?:hard )?limit)\\b|${STATUS_CTX}429\\b)`,
  'i',
);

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
  if (AGENT_RATE_FAILURE_RE.test(value)) return 'RATE_LIMITED';
  if (AGENT_UPSTREAM_FAILURE_RE.test(value)) return 'UPSTREAM_UNAVAILABLE';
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
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  return trimmed.slice(-PROBE_TAIL_BYTES);
}

function withProbeTails({ base, stderrText }: { base: AgentAuthProbeResult; stderrText: string }): AgentAuthProbeResult {
  const result: AgentAuthProbeResult = { ...base };
  const stderrTail = tailString(stderrText);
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
type AuthProbeSpec = NonNullable<RuntimeAgentDef['authProbe']>;

function stringOrEmpty(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

// Classify the probe's combined output and, on a missing-auth result, attach
// bounded stderr context.
function probedFailureWithContext(
  { def, output, stderrText }: { def: AuthProbeDef; output: string; stderrText: string },
  { hostName }: { hostName: string },
): AgentAuthProbeResult | null {
  const failure = classifyProbedAuthFailure(def, output, hostName);
  if (!failure) return null;
  return withProbeTails({ base: failure, stderrText });
}

async function runAuthProbe(
  { def, probe, resolvedBin, env }: { def: AuthProbeDef; probe: AuthProbeSpec; resolvedBin: string; env: RuntimeEnv },
  { hostName }: { hostName: string },
): Promise<AgentAuthProbeResult> {
  const { stdout, stderr } = await execAgentFile({ command: resolvedBin, args: probe.args }, { options: {
    env: env as NodeJS.ProcessEnv,
    timeout: probe.timeoutMs ?? 5000,
    maxBuffer: 1024 * 1024,
  } });
  const stdoutText = stringOrEmpty(stdout);
  const stderrText = stringOrEmpty(stderr);
  const output = `${stdoutText}\n${stderrText}`;
  return (
    probedFailureWithContext({ def, output, stderrText }, { hostName }) ?? { status: 'ok' }
  );
}

function probeRejectionResult(
  { def, probe, error }: { def: AuthProbeDef; probe: AuthProbeSpec; error: unknown },
  { hostName }: { hostName: string },
): AgentAuthProbeResult {
  const err = error as NodeJS.ErrnoException & {
    stdout?: unknown;
    stderr?: unknown;
  };
  const stdoutText = stringOrEmpty(err.stdout);
  const stderrText = stringOrEmpty(err.stderr);
  const output = [err.message, stdoutText, stderrText].join('\n');
  const failure = probedFailureWithContext({ def, output, stderrText }, { hostName });
  if (failure) return failure;
  return withProbeTails({
    base: {
      status: 'unknown',
      message: `${def.name || def.id} authentication status could not be verified with \`${def.id} ${probe.args.join(' ')}\`.`,
    },
    stderrText,
  });
}

// Run an adapter's declared authentication probe (a cheap, side-effect-free
// status/whoami command) and classify the result. Returns null when the
// adapter declares no `authProbe` — those agents are never actively probed;
// their auth status is inferred only from a real chat failure's error text.
export async function probeAgentAuthStatus({ def, resolvedBin, env }: { def: Pick<RuntimeAgentDef, 'id' | 'name' | 'authProbe'>; resolvedBin: string; env: RuntimeEnv }, { hostName = DEFAULT_HOST_NAME }: { hostName?: string } = {}
): Promise<AgentAuthProbeResult | null> {
  const probe = def.authProbe;
  if (!probe) return null;
  if (hasProbeSatisfyingApiKey(def, env)) return { status: 'ok' };
  try {
    return await runAuthProbe({ def, probe, resolvedBin, env }, { hostName });
  } catch (error) {
    return probeRejectionResult({ def, probe, error }, { hostName });
  }
}
