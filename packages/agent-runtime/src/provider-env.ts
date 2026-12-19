/**
 * @module provider-env
 * Per-CLI provider-key environment policy. A host names which credential-shaped variables may ever be
 * forwarded (the policy), which of them the owner opted in for each CLI (`cliProviderKeys`), and where
 * their values come from: the owner's login shell first (so `~/.bash_profile` / `~/.zshrc` exports work
 * in a GUI-launched host), then a private map the host took out of its own environment at boot.
 *
 * A CLI child receives the host environment with every credential-shaped name removed, plus only the
 * names opted in for that CLI. Values are returned to the caller and nowhere else: nothing here logs,
 * caches or throws a value. Diagnostics name the variable, never its value.
 */
/** An environment-shaped map; `process.env` satisfies it. */
export type ProviderEnvMap = Readonly<Record<string, string | undefined>>;
/** Owner opt-in: env NAMES per agent id, for example `{ opencode: ['EXAMPLE_API_KEY'] }`. Never values. */
export type CliProviderKeys = Readonly<Record<string, readonly string[]>>;
/** Reads exactly the requested names from a private store; absent names are simply left out. */
export type ProviderEnvSource = (required: { names: readonly string[] }) => ProviderEnvMap;
/** Reads the owner's login-shell environment. Injected so tests and shell-less hosts never spawn a shell. */
export type LoginShellEnvReader = (required: { baseEnv: ProviderEnvMap }) => Promise<ProviderEnvMap>;
/** The shape of `readLoginShellEnvironment` from `@jini-ai/platform/child-environment`. The host passes that
 * function in: engine layering lets agent-runtime import only core and protocol, so it cannot import it itself. */
export type LoginShellEnvironmentRead = (required: {
  baseEnv: ProviderEnvMap; excludedPrefixes: readonly string[]; excludedKeys: readonly string[];
}) => Promise<ProviderEnvMap>;

/** Which variable names count as credentials, and which of those can never be forwarded. */
export interface ProviderEnvPolicy {
  /** A name matching any pattern (compared upper-cased) is a credential: held out of children unless opted in. */
  readonly patterns: readonly RegExp[];
  /** Credential names that can never be opted in: engine, loader and proxy variables, plus the host's own. */
  readonly deniedPrefixes: readonly string[];
  readonly deniedNames: readonly string[];
  readonly deniedSuffixes: readonly string[];
  /** The most names one CLI may receive. */
  readonly maxNamesPerAgent: number;
}

/** Default credential shapes: names ending in `_API_KEY`, `_TOKEN` or `_SECRET`. Hosts can add more. */
export const DEFAULT_PROVIDER_ENV_PATTERNS: readonly RegExp[] = Object.freeze([/_API_KEY$/, /_TOKEN$/, /_SECRET$/]);
/** The engine's own namespace and loader variables are never forwarded, whatever the host adds. */
export const DEFAULT_PROVIDER_ENV_DENIED_PREFIXES: readonly string[] = Object.freeze(['JINI_', 'NODE_', 'LD_', 'DYLD_']);
export const DEFAULT_PROVIDER_ENV_DENIED_SUFFIXES: readonly string[] = Object.freeze(['_PROXY']);
export const DEFAULT_PROVIDER_ENV_MAX_NAMES = 16;
/** Longest forwardable value; anything longer is treated as unset. */
export const PROVIDER_ENV_MAX_VALUE_LENGTH = 4096;
const MAX_NAME_LENGTH = 128;
const NAME_SHAPE = /^[A-Z][A-Z0-9_]*$/;
const AGENT_ID_SHAPE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

/** Build a policy: the default patterns plus the host's, and the default deny lists plus the host's.
 * `replaceDefaultPatterns` drops the default patterns so the host's list is the whole definition.
 * @throws TypeError for a pattern with the `g` or `y` flag (stateful `test` would skip names).
 * @throws RangeError when `maxNamesPerAgent` is not a positive integer.
 * @example createProviderEnvPolicy({ patterns: [/_KEY$/], deniedPrefixes: ['ACME_'] })
 */
export function createProviderEnvPolicy(optional: {
  patterns?: readonly RegExp[]; replaceDefaultPatterns?: boolean;
  deniedPrefixes?: readonly string[]; deniedNames?: readonly string[]; deniedSuffixes?: readonly string[];
  maxNamesPerAgent?: number;
} = {}): ProviderEnvPolicy {
  const extra = optional.patterns ?? [];
  assertStatelessPatterns({ patterns: extra });
  const maxNamesPerAgent = positiveMaxNames({ value: optional.maxNamesPerAgent ?? DEFAULT_PROVIDER_ENV_MAX_NAMES });
  return Object.freeze({
    patterns: frozenUnion({ base: optional.replaceDefaultPatterns ? [] : DEFAULT_PROVIDER_ENV_PATTERNS, extra }),
    deniedPrefixes: frozenUnion({ base: DEFAULT_PROVIDER_ENV_DENIED_PREFIXES, extra: optional.deniedPrefixes }),
    deniedNames: frozenUnion({ base: [], extra: optional.deniedNames }),
    deniedSuffixes: frozenUnion({ base: DEFAULT_PROVIDER_ENV_DENIED_SUFFIXES, extra: optional.deniedSuffixes }),
    maxNamesPerAgent,
  });
}

function assertStatelessPatterns({ patterns }: { patterns: readonly RegExp[] }): void {
  for (const pattern of patterns) {
    if (pattern.global || pattern.sticky) {
      throw new TypeError(`Provider env pattern ${String(pattern)} must not use the g or y flag: RegExp.test would then skip matching names`);
    }
  }
}

function positiveMaxNames({ value }: { value: number }): number {
  if (!Number.isInteger(value) || value < 1) {
    throw new RangeError(`Provider env maxNamesPerAgent must be a positive integer, got ${String(value)}`);
  }
  return value;
}

function frozenUnion<T>({ base, extra }: { base: readonly T[]; extra: readonly T[] | undefined }): readonly T[] {
  return Object.freeze([...base, ...(extra ?? [])]);
}

const defaultPolicy = createProviderEnvPolicy();

/** True when the name is credential-shaped under the policy, compared upper-cased so `example_token` is caught too.
 * Every such name is removed from a CLI child's environment unless that CLI opted it in.
 */
export function isCredentialEnvName({ name }: { name: string }, { policy = defaultPolicy }: { policy?: ProviderEnvPolicy } = {}): boolean {
  const upper = name.toUpperCase();
  return policy.patterns.some(pattern => pattern.test(upper));
}

/** True only for an upper-case, credential-shaped name of at most 128 characters outside every deny list:
 * the names that may be held privately and opted in for a CLI.
 * @example isProviderEnvNameAllowed({ name: 'EXAMPLE_API_KEY' }) // true; NODE_AUTH_TOKEN and HTTP_PROXY are false
 */
export function isProviderEnvNameAllowed({ name }: { name: string }, { policy = defaultPolicy }: { policy?: ProviderEnvPolicy } = {}): boolean {
  return name.length <= MAX_NAME_LENGTH && NAME_SHAPE.test(name) && isCredentialEnvName({ name }, { policy })
    && !policy.deniedNames.includes(name)
    && !policy.deniedPrefixes.some(prefix => name.startsWith(prefix))
    && !policy.deniedSuffixes.some(suffix => name.endsWith(suffix));
}

/** A forwardable value, or `undefined` when it is not a string, blank, over 4096 characters, or contains NUL/CR/LF. */
export function providerEnvValue({ value }: { value: unknown }): string | undefined {
  return typeof value === 'string' && value.trim() !== '' && value.length <= PROVIDER_ENV_MAX_VALUE_LENGTH && !/[\0\r\n]/.test(value)
    ? value : undefined;
}

/** A copy of `env` with every credential-shaped name removed: the base every CLI child starts from.
 * A supplied allowlist selects the caller's trusted names exactly.
 */
export function withoutCredentialEnv(
  { env }: { env: ProviderEnvMap },
  { policy = defaultPolicy, allowlist }: { policy?: ProviderEnvPolicy; allowlist?: readonly string[] } = {},
): Record<string, string> {
  const names = allowlist && new Set(allowlist);
  const entries: [string, string][] = [];
  for (const [name, value] of Object.entries(env)) {
    // An explicit list is authoritative and case-sensitive, including on Windows.
    if (value !== undefined && (names ? names.has(name) : !isCredentialEnvName({ name }, { policy }))) {
      entries.push([name, value]);
    }
  }
  return Object.fromEntries(entries);
}

/** Private copy of the allowed credential names in `env`, without touching `env`. */
function heldValues({ env, policy }: { env: ProviderEnvMap; policy: ProviderEnvPolicy }): Map<string, string> {
  const held = new Map<string, string>();
  for (const [name, value] of Object.entries(env)) {
    if (value !== undefined && isProviderEnvNameAllowed({ name }, { policy })) held.set(name, value);
  }
  return held;
}

function sourceOf({ held }: { held: ReadonlyMap<string, string> }): ProviderEnvSource {
  return ({ names }) => Object.fromEntries(names.filter(name => held.has(name)).map(name => [name, held.get(name)]));
}

/** Move the allowed credential names out of the live environment into a private source, at boot, so no
 * process the host spawns later inherits them by accident. Denied names (the host's own tokens) stay put.
 * A login-shell read still works afterwards: it starts a fresh shell that reads its own profile.
 * @example const source = holdProviderEnvironment({ env: process.env }); source({ names: ['EXAMPLE_API_KEY'] })
 */
export function holdProviderEnvironment({ env }: { env: Record<string, string | undefined> }, { policy = defaultPolicy }: { policy?: ProviderEnvPolicy } = {}): ProviderEnvSource {
  const held = heldValues({ env, policy });
  for (const name of held.keys()) delete env[name];
  return sourceOf({ held });
}

/** The same private source as {@link holdProviderEnvironment}, copied without mutating `env`. */
export function copyProviderEnvironment({ env }: { env: ProviderEnvMap }, { policy = defaultPolicy }: { policy?: ProviderEnvPolicy } = {}): ProviderEnvSource {
  return sourceOf({ held: heldValues({ env, policy }) });
}

/** Adapt the platform's login-shell reader into a {@link LoginShellEnvReader}. Only requested names are ever
 * picked from its result, so nothing is excluded here.
 * @example
 * import { readLoginShellEnvironment } from '@jini-ai/platform/child-environment';
 * const loginShell = loginShellEnvReader({ read: readLoginShellEnvironment });
 */
export function loginShellEnvReader({ read }: { read: LoginShellEnvironmentRead }): LoginShellEnvReader {
  return ({ baseEnv }) => read({ baseEnv, excludedPrefixes: [], excludedKeys: [] });
}

export type ProviderEnvDiagnosticCode =
  | 'PROVIDER_ENV_UNSET' | 'PROVIDER_ENV_INVALID_VALUE' | 'PROVIDER_ENV_NAME_NOT_ALLOWED'
  | 'PROVIDER_ENV_TOO_MANY_NAMES' | 'PROVIDER_ENV_UNKNOWN_AGENT';

/** Why one opted-in name did not reach its CLI. `name` and `message` never carry a value. */
export interface ProviderEnvDiagnostic {
  readonly code: ProviderEnvDiagnosticCode;
  readonly agentId: string;
  /** The variable name, or `null` when the entry is not a variable name at all (it is then never echoed). */
  readonly name: string | null;
  readonly message: string;
}

/** Resolved values per agent id, and a diagnostic for every opted-in name that did not resolve. */
export interface ProviderEnvResolution {
  readonly values: Readonly<Record<string, Readonly<Record<string, string>>>>;
  readonly diagnostics: readonly ProviderEnvDiagnostic[];
}

/** Thrown by a strict {@link ProviderEnvResolver.credentialEnv}; the message lists names, never values. */
export class ProviderEnvError extends Error {
  readonly code: ProviderEnvDiagnosticCode;
  readonly diagnostics: readonly ProviderEnvDiagnostic[];
  constructor({ diagnostics }: { diagnostics: readonly [ProviderEnvDiagnostic, ...ProviderEnvDiagnostic[]] }) {
    super(diagnostics.map(diagnostic => `[${diagnostic.code}] ${diagnostic.message}`).join('\n'));
    this.name = 'ProviderEnvError';
    this.code = diagnostics[0].code;
    this.diagnostics = diagnostics;
  }
}

/** Shown for an agent id; anything not shaped like an id is not echoed, in case a value was pasted there. */
function agentLabel({ agentId }: { agentId: string }): string {
  return AGENT_ID_SHAPE.test(agentId) ? `the "${agentId}" CLI` : 'a CLI whose id is not shown (it is not shaped like an agent id)';
}

function diagnostic({ code, agentId, name }: { code: ProviderEnvDiagnosticCode; agentId: string; name: string | null }, { max }: { max: number }): ProviderEnvDiagnostic {
  const cli = agentLabel({ agentId });
  const subject = name ?? 'An entry that is not an environment variable name';
  const messages: Record<ProviderEnvDiagnosticCode, string> = {
    PROVIDER_ENV_UNSET: `${subject} is enabled for ${cli} but has no value in the login shell or the host environment. `
      + `Export ${subject} in your shell profile (for example ~/.zshrc or ~/.bash_profile) or set it before starting the host, then retry.`,
    PROVIDER_ENV_INVALID_VALUE: `${subject} is enabled for ${cli} but its value cannot be forwarded: it is blank, longer than `
      + `${PROVIDER_ENV_MAX_VALUE_LENGTH} characters, or contains a line break or NUL. Fix the exported value, then retry.`,
    PROVIDER_ENV_NAME_NOT_ALLOWED: `${subject} is enabled for ${cli} but is not an allowed provider credential name under the host's policy `
      + '(upper-case, credential-shaped, and not an engine, loader or proxy variable), so it was not forwarded.',
    PROVIDER_ENV_TOO_MANY_NAMES: `${subject} is enabled for ${cli} but exceeds the limit of ${max} provider keys per CLI, so it was not forwarded.`,
    PROVIDER_ENV_UNKNOWN_AGENT: `${subject} is enabled for ${cli}, which is not a known CLI, so it was not forwarded.`,
  };
  return { code, agentId, name, message: messages[code] };
}

interface Selection { readonly names: Record<string, string[]>; readonly diagnostics: ProviderEnvDiagnostic[] }

/** Shown in a diagnostic only when shaped like an env name, in case a value was pasted there. */
function shownName(name: string): string | null {
  return NAME_SHAPE.test(name) && name.length <= MAX_NAME_LENGTH ? name : null;
}

interface SelectionContext { readonly policy: ProviderEnvPolicy; readonly diagnostics: ProviderEnvDiagnostic[] }

/** Every name opted in for an unknown agent id is diagnosed and dropped. */
function diagnoseUnknownAgent({ agentId, requested }: { agentId: string; requested: readonly string[] }, { policy, diagnostics }: SelectionContext): void {
  for (const name of new Set(requested)) {
    diagnostics.push(diagnostic({ code: 'PROVIDER_ENV_UNKNOWN_AGENT', agentId, name: shownName(name) }, { max: policy.maxNamesPerAgent }));
  }
}

/** One agent's names, deduped, policy-checked and capped at `maxNamesPerAgent`; each dropped name is diagnosed. */
function selectAgentNames({ agentId, requested }: { agentId: string; requested: readonly string[] }, { policy, diagnostics }: SelectionContext): string[] {
  const max = policy.maxNamesPerAgent;
  const kept: string[] = [];
  for (const name of new Set(requested)) {
    if (!isProviderEnvNameAllowed({ name }, { policy })) diagnostics.push(diagnostic({ code: 'PROVIDER_ENV_NAME_NOT_ALLOWED', agentId, name: shownName(name) }, { max }));
    else if (kept.length >= max) diagnostics.push(diagnostic({ code: 'PROVIDER_ENV_TOO_MANY_NAMES', agentId, name }, { max }));
    else kept.push(name);
  }
  return kept;
}

/** Re-check the owner's selection against the policy: dedupe, drop and diagnose what cannot be forwarded. */
function normalizedSelection(
  { keys, agentIds }: { keys: CliProviderKeys; agentIds: readonly string[] | undefined },
  { policy, isKnownAgent }: { policy: ProviderEnvPolicy; isKnownAgent: ((required: { agentId: string }) => boolean) | undefined },
): Selection {
  const names: Record<string, string[]> = {};
  const context: SelectionContext = { policy, diagnostics: [] };
  for (const [agentId, requested] of Object.entries(keys)) {
    if (agentIds && !agentIds.includes(agentId)) continue;
    if (isKnownAgent && !isKnownAgent({ agentId })) {
      diagnoseUnknownAgent({ agentId, requested }, context);
      continue;
    }
    const kept = selectAgentNames({ agentId, requested }, context);
    if (kept.length) names[agentId] = kept;
  }
  return { names, diagnostics: context.diagnostics };
}

function pickValues({ env, names }: { env: ProviderEnvMap | undefined; names: readonly string[] }): Record<string, string> {
  const picked: Record<string, string> = {};
  for (const name of names) {
    const value = providerEnvValue({ value: env?.[name] });
    if (value !== undefined) picked[name] = value;
  }
  return picked;
}

/** A failing optional source reads as "unset"; its error is dropped because its text could echo a value. */
async function guarded<T>({ read }: { read: () => T | Promise<T> }): Promise<T | undefined> {
  try { return await read(); } catch { return undefined; }
}

/** Resolves opted-in names for CLIs. Nothing is cached, so a rotated key is picked up on the next call. */
export interface ProviderEnvResolver {
  readonly policy: ProviderEnvPolicy;
  /** Resolve every opted-in agent (or only `agentIds`). The login shell is read only when a name is selected. */
  resolve(required?: Record<string, never>, optional?: { agentIds?: readonly string[] }): Promise<ProviderEnvResolution>;
  /** Only this agent's resolved names, for the executor's `credentialEnv`. `strict` throws {@link ProviderEnvError} on any diagnostic. */
  credentialEnv(required: { agentId: string }, optional?: { strict?: boolean }): Promise<{ env: Record<string, string>; diagnostics: readonly ProviderEnvDiagnostic[] }>;
  /** A complete child env: `hostEnv` without credential-shaped names, plus only this agent's resolved names. */
  childEnv(required: { agentId: string; hostEnv: ProviderEnvMap }, optional?: { strict?: boolean }): Promise<{ env: Record<string, string>; diagnostics: readonly ProviderEnvDiagnostic[] }>;
}

/** Bind the policy, the owner's opt-in and the two value sources.
 * @param required.cliProviderKeys - The owner opt-in, or a getter so a settings change applies on the next call.
 * @param required.baseEnv - Bootstrap env handed to the login-shell reader (PATH, HOME, SHELL…).
 * @param required.loginShell - Read first, every time a name is selected. A Node host passes
 * `loginShellEnvReader({ read: readLoginShellEnvironment })`; `null` is an explicit "no login shell" (tests,
 * shell-less hosts). It is required so a host cannot silently lose `~/.zshrc` exports by omitting it.
 * @param optional.source - The private map held at boot ({@link holdProviderEnvironment}); read only for names the login shell lacks.
 * @param optional.isKnownAgent - When given, names opted in for an unknown agent id are diagnosed and dropped.
 * @example
 * const resolver = createProviderEnvResolver({ cliProviderKeys: { opencode: ['EXAMPLE_API_KEY'] }, baseEnv: hostEnv, loginShell }, { source });
 * const { env } = await resolver.childEnv({ agentId: 'opencode', hostEnv });
 */
export function createProviderEnvResolver(
  required: { cliProviderKeys: CliProviderKeys | (() => CliProviderKeys); baseEnv: ProviderEnvMap; loginShell: LoginShellEnvReader | null },
  optional: { policy?: ProviderEnvPolicy; source?: ProviderEnvSource; isKnownAgent?: (required: { agentId: string }) => boolean } = {},
): ProviderEnvResolver {
  const policy = optional.policy ?? defaultPolicy;
  const loginShell = required.loginShell;
  const keys = (): CliProviderKeys => (typeof required.cliProviderKeys === 'function' ? required.cliProviderKeys() : required.cliProviderKeys);

  async function resolve(_required: Record<string, never> = {}, { agentIds }: { agentIds?: readonly string[] } = {}): Promise<ProviderEnvResolution> {
    const selection = normalizedSelection({ keys: keys(), agentIds }, { policy, isKnownAgent: optional.isKnownAgent });
    const names = [...new Set(Object.values(selection.names).flat())];
    if (!names.length) return { values: {}, diagnostics: selection.diagnostics };
    const login = loginShell ? await guarded({ read: () => loginShell({ baseEnv: required.baseEnv }) }) : undefined;
    const found = pickValues({ env: login, names });
    const rest = names.filter(name => !(name in found));
    const source = optional.source;
    const held = rest.length && source ? await guarded({ read: () => source({ names: rest }) }) : undefined;
    const all = { ...found, ...pickValues({ env: held, names: rest }) };
    const present = (name: string) => typeof login?.[name] === 'string' || typeof held?.[name] === 'string';
    const values: Record<string, Record<string, string>> = {};
    const diagnostics = [...selection.diagnostics];
    for (const [agentId, list] of Object.entries(selection.names)) {
      values[agentId] = pickValues({ env: all, names: list });
      for (const name of list.filter(item => !(item in all))) {
        diagnostics.push(diagnostic({ code: present(name) ? 'PROVIDER_ENV_INVALID_VALUE' : 'PROVIDER_ENV_UNSET', agentId, name }, { max: policy.maxNamesPerAgent }));
      }
    }
    return { values, diagnostics };
  }

  async function credentialEnv({ agentId }: { agentId: string }, { strict = false }: { strict?: boolean } = {}) {
    const resolution = await resolve({}, { agentIds: [agentId] });
    const [first, ...others] = resolution.diagnostics;
    if (strict && first) throw new ProviderEnvError({ diagnostics: [first, ...others] });
    return { env: { ...resolution.values[agentId] }, diagnostics: resolution.diagnostics };
  }

  return {
    policy,
    resolve,
    credentialEnv,
    async childEnv({ agentId, hostEnv }, childOptional = {}) {
      const resolved = await credentialEnv({ agentId }, childOptional);
      return { env: { ...withoutCredentialEnv({ env: hostEnv }, { policy }), ...resolved.env }, diagnostics: resolved.diagnostics };
    },
  };
}
