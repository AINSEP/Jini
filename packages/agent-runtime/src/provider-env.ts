import { recordFallback } from '@jini-ai/core/contracts/observability-module';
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
 *
 * A host may also supply the keys a person saved for a CLI (`savedKeys`). Saving a key is the opt-in for
 * that name and that CLI, for the exact names in the CLI's provider table, and it wins over the login shell
 * and the held map.
 */
import {
  AGENT_ID_SHAPE, MAX_NAME_LENGTH, NAME_SHAPE, defaultPolicy, isCredentialEnvName, isProviderEnvNameAllowed,
  providerEnvValue, PROVIDER_ENV_MAX_VALUE_LENGTH, DEFAULT_PROVIDER_ENV_DENIED_PREFIXES,
  DEFAULT_PROVIDER_ENV_DENIED_SUFFIXES, type ProviderEnvPolicy,
} from './provider-env-policy.js';
export {
  createProviderEnvPolicy, isCredentialEnvName, isProviderEnvNameAllowed, providerEnvValue,
  DEFAULT_PROVIDER_ENV_PATTERNS, DEFAULT_PROVIDER_ENV_DENIED_PREFIXES, DEFAULT_PROVIDER_ENV_DENIED_SUFFIXES,
  DEFAULT_PROVIDER_ENV_MAX_NAMES, PROVIDER_ENV_MAX_VALUE_LENGTH, type ProviderEnvPolicy,
} from './provider-env-policy.js';

import { createHmac, randomBytes } from 'node:crypto';
import { isCatalogEnvName, isProviderKeySaved, providerKeyFields } from '@jini-ai/core/provider-keys';
import type { RuntimeProviderKeyField } from '@jini-ai/core/contracts/agents';
import { BUILT_IN_PROVIDER_KEY_TABLES, withProviderKeyAliases, type ProviderKeyTables } from './provider-keys.js';

export { BUILT_IN_PROVIDER_KEY_TABLES, OPENCODE_PROVIDER_KEYS, opencodeProviderKeyTables, type ProviderKeyTables } from './provider-keys.js';
export { providerKeysFromCatalog, type ProviderCatalog } from './provider-key-catalog.js';

/** An environment-shaped map; `process.env` satisfies it. */
export type ProviderEnvMap = Readonly<Record<string, string | undefined>>;
/** Owner opt-in: env NAMES per agent id, for example `{ opencode: ['EXAMPLE_API_KEY'] }`. Never values. */
export type CliProviderKeys = Readonly<Record<string, readonly string[]>>;
/** Reads exactly the requested names from a private store; absent names are simply left out. */
export type ProviderEnvSource = (required: { names: readonly string[] }) => ProviderEnvMap;
/**
 * Reads the keys a person saved for one CLI, from the host's store, possibly in another process. Leave out a
 * name with no saved key. Reject when a saved key may exist and cannot be read: no other key is then passed
 * under that name.
 * When providerId is present, read only that provider’s records, including for shared names.
 */
export type SavedProviderKeySource = (
  required: { agentId: string; providerId?: string; names: readonly string[] },
  optional: { signal: AbortSignal },
) => Promise<ProviderEnvMap>;
/** How long one saved-key read may take. */
export const DEFAULT_SAVED_KEY_TIMEOUT_MS = 5_000;
/** Reads the owner's login-shell environment. Injected so tests and shell-less hosts never spawn a shell. */
export type LoginShellEnvReader = (required: { baseEnv: ProviderEnvMap }) => Promise<ProviderEnvMap>;
/** The shape of `readLoginShellEnvironment` from `@jini-ai/platform/child-environment`. The host passes that
 * function in: engine layering lets agent-runtime import only core and protocol, so it cannot import it itself. */
export type LoginShellEnvironmentRead = (required: {
  baseEnv: ProviderEnvMap; excludedPrefixes: readonly string[]; excludedKeys: readonly string[];
}) => Promise<ProviderEnvMap>;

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
  | 'PROVIDER_ENV_TOO_MANY_NAMES' | 'PROVIDER_ENV_UNKNOWN_AGENT' | 'PROVIDER_ENV_SAVED_KEY_UNREADABLE';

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
  /**
   * Only with `savedKeys`: one fingerprint per resolved agent id, which changes when its values do. Put it in
   * a live-session or model-probe cache key. It is keyed with a secret made at process start, so it cannot be
   * compared across processes. Do not log it.
   */
  readonly fingerprints?: Readonly<Record<string, string>>;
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
  const unreadable = name ? `The saved key for ${name} of ${cli}` : `The saved keys of ${cli}`;
  const messages: Record<ProviderEnvDiagnosticCode, string> = {
    PROVIDER_ENV_UNSET: `${subject} is enabled for ${cli} but has no value in the login shell or the host environment. `
      + `Export ${subject} in your shell profile (for example ~/.zshrc or ~/.bash_profile) or set it before starting the host, then retry.`,
    PROVIDER_ENV_INVALID_VALUE: `${subject} is enabled for ${cli} but its value cannot be forwarded: it is blank, longer than `
      + `${PROVIDER_ENV_MAX_VALUE_LENGTH} characters, or contains a line break or NUL. Fix the exported value, then retry.`,
    PROVIDER_ENV_NAME_NOT_ALLOWED: `${subject} is enabled for ${cli} but is not an allowed provider credential name under the host's policy `
      + '(upper-case, credential-shaped, and not an engine, loader or proxy variable), so it was not forwarded.',
    PROVIDER_ENV_TOO_MANY_NAMES: `${subject} is enabled for ${cli} but exceeds the limit of ${max} provider keys per CLI, so it was not forwarded.`,
    PROVIDER_ENV_UNKNOWN_AGENT: `${subject} is enabled for ${cli}, which is not a known CLI, so it was not forwarded.`,
    PROVIDER_ENV_SAVED_KEY_UNREADABLE: `${unreadable} could not be read, so no key was passed under ${name ? 'that name' : 'its provider names'}. `
      + 'Check the credential store, or save the key again, then retry.',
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

const fingerprintSecret = randomBytes(32);

function fingerprintOf({ agentId, env }: { agentId: string; env: Readonly<Record<string, string>> }): string {
  const entries = Object.entries(env).sort(([a], [b]) => a.localeCompare(b));
  return createHmac('sha256', fingerprintSecret).update(JSON.stringify([agentId, entries])).digest('hex');
}

/** One saved-key read, bounded. `undefined` means unreadable; the error is dropped as it could echo a key. */
async function readSaved(
  { source, ...query }: { source: SavedProviderKeySource } & Parameters<SavedProviderKeySource>[0],
  { timeoutMs }: { timeoutMs: number },
): Promise<ProviderEnvMap | undefined> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<undefined>(resolve => {
    timer = setTimeout(() => { controller.abort(); resolve(undefined); }, timeoutMs);
  });
  try {
    return await Promise.race([guarded({ read: () => source(query, { signal: controller.signal }) }), deadline]);
  } finally {
    clearTimeout(timer);
  }
}

/** What the saved keys decide for one CLI: the values to pass, and the names nothing else may fill. */
interface SavedKeys {
  readonly values: Record<string, string>;
  readonly withheld: ReadonlySet<string>;
  readonly diagnostics: readonly ProviderEnvDiagnostic[];
}

const NO_SAVED_KEYS: SavedKeys = { values: {}, withheld: new Set(), diagnostics: [] };

/**
 * A name a person saved a value under. It comes from the CLI's provider table, so it may be a plain
 * setting (a region, a host) that is not credential-shaped. The engine, loader and proxy deny lists
 * apply under any policy.
 */
function isSavedNameAllowed({ name, policy }: { name: string; policy: ProviderEnvPolicy }): boolean {
  if (DEFAULT_PROVIDER_ENV_DENIED_PREFIXES.some(prefix => name.startsWith(prefix))) return false;
  if (DEFAULT_PROVIDER_ENV_DENIED_SUFFIXES.some(suffix => name.endsWith(suffix))) return false;
  return isProviderEnvNameAllowed({ name }, { policy }) || (isCatalogEnvName({ name }) && !isDeniedByHost({ name, policy }));
}

function isDeniedByHost({ name, policy }: { name: string; policy: ProviderEnvPolicy }): boolean {
  return policy.deniedNames.includes(name) || policy.deniedPrefixes.some(prefix => name.startsWith(prefix))
    || policy.deniedSuffixes.some(suffix => name.endsWith(suffix));
}

/** Why a saved entry cannot be passed, or its value. */
function savedEntry({ raw, name, policy }: { raw: unknown; name: string; policy: ProviderEnvPolicy }): { value: string } | { code: ProviderEnvDiagnosticCode } {
  if (!isSavedNameAllowed({ name, policy })) return { code: 'PROVIDER_ENV_NAME_NOT_ALLOWED' };
  const value = providerEnvValue({ value: raw });
  return value === undefined ? { code: 'PROVIDER_ENV_INVALID_VALUE' } : { value };
}

/** Each variable of a CLI's table once: providers may share one. */
function tableFields({ table }: { table: ProviderKeyTables[string] }): RuntimeProviderKeyField[] {
  const fields = table.flatMap(provider => providerKeyFields({ provider }));
  return [...new Map(fields.map(item => [item.envName, item])).values()];
}

/**
 * Nothing under the table's names is passed, because any of them may have a saved key. With hundreds of
 * providers, only the names the owner opted in are reported; with none, one entry says the read failed.
 */
function unreadableKeys(
  { agentId, fields, optedIn }: { agentId: string; fields: readonly RuntimeProviderKeyField[]; optedIn: readonly string[] },
  { max }: { max: number },
): SavedKeys {
  const withheld = new Set(fields.flatMap(({ envName, alsoReadFrom = [] }) => [envName, ...alsoReadFrom]));
  const wanted = fields.filter(({ envName, alsoReadFrom = [] }) => [envName, ...alsoReadFrom].some(name => optedIn.includes(name)));
  const reported = fields.length <= max ? fields.map(item => item.envName) : wanted.map(item => item.envName);
  const names: (string | null)[] = reported.length > 0 ? reported : [null];
  return { values: {}, withheld, diagnostics: names.map(name => diagnostic({ code: 'PROVIDER_ENV_SAVED_KEY_UNREADABLE', agentId, name }, { max })) };
}

function savedKeysFrom(
  { agentId, fields, found }: { agentId: string; fields: readonly RuntimeProviderKeyField[]; found: ProviderEnvMap },
  { policy, max }: { policy: ProviderEnvPolicy; max: number },
): SavedKeys {
  const values: Record<string, string> = {};
  const withheld = new Set<string>();
  const diagnostics: ProviderEnvDiagnostic[] = [];
  // A store that answered and has no key for a name leaves that name to the other sources.
  for (const { envName: name, alsoReadFrom = [] } of fields.filter(item => found[item.envName] !== undefined)) {
    const entry = savedEntry({ raw: found[name], name, policy });
    if ('value' in entry) { values[name] = entry.value; continue; }
    // Another name's value would be a different key from the one the person saved.
    for (const blocked of [name, ...alsoReadFrom]) withheld.add(blocked);
    diagnostics.push(diagnostic({ code: entry.code, agentId, name }, { max }));
  }
  return { values, withheld, diagnostics };
}

/** A failing optional source reads as "unset"; its error is dropped because its text could echo a value. */
async function guarded<T>({ read, failed }: { read: () => T | Promise<T>; failed?: (error: unknown) => void }): Promise<T | undefined> {
  try { return await read(); } catch (error) { failed?.(error); return undefined; }
}

/** Resolves opted-in names for CLIs. Nothing is cached, so a rotated key is picked up on the next call. */
export interface ProviderEnvResolver {
  readonly policy: ProviderEnvPolicy;
  /** Resolve every opted-in agent (or only `agentIds`). The login shell is read only when a name is selected. */
  resolve(required?: Record<string, never>, optional?: { agentIds?: readonly string[] }): Promise<ProviderEnvResolution>;
  /** Only this agent's resolved names, for the executor's `credentialEnv`. `strict` throws {@link ProviderEnvError} on any diagnostic.
   * Pass providerId to limit a run to the selected provider. */
  credentialEnv(required: { agentId: string; providerId?: string }, optional?: { strict?: boolean }): Promise<{ env: Record<string, string>; diagnostics: readonly ProviderEnvDiagnostic[]; fingerprint?: string }>;
  /** A complete child env: `hostEnv` without credential-shaped names, plus only this agent's resolved names. */
  childEnv(required: { agentId: string; providerId?: string; hostEnv: ProviderEnvMap }, optional?: { strict?: boolean }): Promise<{ env: Record<string, string>; diagnostics: readonly ProviderEnvDiagnostic[]; fingerprint?: string }>;
}

/** Limit both the vault query and inherited names before any value is read. */
function selectProvider({ agentId, providerId }: { agentId: string; providerId: string }, tables: ProviderKeyTables, keys: CliProviderKeys) {
  const table = tables[agentId]?.filter(provider => provider.providerId === providerId) ?? [];
  const names = new Set(tableFields({ table }).flatMap(field => [field.envName, ...(field.alsoReadFrom ?? [])]));
  return { tables: { [agentId]: table }, keys: { [agentId]: (keys[agentId] ?? []).filter(name => names.has(name)) } };
}

function missingKey(agentId: string, tables: ProviderKeyTables, env: ProviderEnvMap): ProviderEnvDiagnostic | undefined {
  const provider = tables[agentId]?.[0];
  if (provider && isProviderKeySaved({ provider, savedNames: new Set(Object.keys(env)) })) return undefined;
  const name = provider ? shownName(provider.envName) : null;
  const message = provider ? 'Save the required provider credentials for ' + agentLabel({ agentId }) + ' (' + (name ?? 'API key') + ').'
    : 'The selected provider has no key mapping for ' + agentLabel({ agentId }) + '.';
  return { agentId, code: 'PROVIDER_ENV_UNSET', name, message };
}

/** The opted-in names' values: the login shell first, then the map held at boot. */
async function readOptedIn(names: readonly string[], { loginShell, baseEnv, source, observability }: {
  observability: Parameters<typeof recordFallback>[0]['port'];
  loginShell: LoginShellEnvReader | null; baseEnv: ProviderEnvMap; source: ProviderEnvSource | undefined;
}) {
  if (!names.length) return { values: {} as Record<string, string>, present: () => false };
  const login = loginShell ? await guarded({ read: () => loginShell({ baseEnv }),
    failed: error => recordFallback({ port: observability, wanted: 'login', used: source ? 'held' : 'unset',
      reasonCode: 'LOGIN_UNAVAILABLE', error }),
  }) : undefined;
  const found = pickValues({ env: login, names });
  const rest = names.filter(name => !(name in found));
  const held = rest.length && source ? await guarded({ read: () => source({ names: rest }) }) : undefined;
  return {
    values: { ...found, ...pickValues({ env: held, names: rest }) },
    present: (name: string) => typeof login?.[name] === 'string' || typeof held?.[name] === 'string',
  };
}

/** Bind the policy, the owner's opt-in and the two value sources.
 * @param required.cliProviderKeys - The owner opt-in, or a getter so a settings change applies on the next call.
 * @param required.baseEnv - Bootstrap env handed to the login-shell reader (PATH, HOME, SHELL…).
 * @param required.loginShell - Read first, every time a name is selected. A Node host passes
 * `loginShellEnvReader({ read: readLoginShellEnvironment })`; `null` is an explicit "no login shell" (tests,
 * shell-less hosts). It is required so a host cannot silently lose `~/.zshrc` exports by omitting it.
 * @param optional.source - The private map held at boot ({@link holdProviderEnvironment}); read only for names the login shell lacks.
 * @param optional.isKnownAgent - When given, names opted in for an unknown agent id are diagnosed and dropped.
 * @param optional.savedKeys - The keys a person saved, asked per agent id on every call. See {@link SavedProviderKeySource}.
 * @param optional.savedKeyPolicy - The policy for saved names, when it differs from the one for inherited names: a
 * host may block a prefix for inherited variables and still allow the exact table name for a saved key.
 * @param optional.savedKeyTimeoutMs - How long one saved-key read may take; {@link DEFAULT_SAVED_KEY_TIMEOUT_MS}.
 * @param optional.providerKeys - Each CLI's provider table; by default the built-in ones.
 * @example
 * const resolver = createProviderEnvResolver({ cliProviderKeys: { opencode: ['EXAMPLE_API_KEY'] }, baseEnv: hostEnv, loginShell }, { source });
 * const { env } = await resolver.childEnv({ agentId: 'opencode', hostEnv });
 */
export function createProviderEnvResolver(
  required: { cliProviderKeys: CliProviderKeys | (() => CliProviderKeys); baseEnv: ProviderEnvMap; loginShell: LoginShellEnvReader | null },
  optional: {
    observability?: Parameters<typeof recordFallback>[0]['port'];
    policy?: ProviderEnvPolicy; source?: ProviderEnvSource; isKnownAgent?: (required: { agentId: string }) => boolean;
    savedKeys?: SavedProviderKeySource; savedKeyPolicy?: ProviderEnvPolicy; savedKeyTimeoutMs?: number; providerKeys?: ProviderKeyTables;
  } = {},
): ProviderEnvResolver {
  const policy = optional.policy ?? defaultPolicy;
  const loginShell = required.loginShell;
  const keys = (): CliProviderKeys => (typeof required.cliProviderKeys === 'function' ? required.cliProviderKeys() : required.cliProviderKeys);

  const savedPolicy = optional.savedKeyPolicy ?? policy;
  const timeoutMs = optional.savedKeyTimeoutMs ?? DEFAULT_SAVED_KEY_TIMEOUT_MS;
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) throw new RangeError(`Provider env savedKeyTimeoutMs must be a positive number, got ${timeoutMs}`);
  const tables = optional.providerKeys ?? BUILT_IN_PROVIDER_KEY_TABLES;

  /** Nothing is cached: a replaced or removed key applies to the next call. */
  async function savedFor(agentId: string, selected: ProviderKeyTables, providerId?: string): Promise<SavedKeys> {
    const source = optional.savedKeys;
    const table = selected[agentId];
    if (!source || !table?.length) return NO_SAVED_KEYS;
    const fields = tableFields({ table });
    const found = await readSaved({ source, agentId, ...(providerId === undefined ? {} : { providerId }), names: fields.map(item => item.envName) }, { timeoutMs });
    const limit = { max: policy.maxNamesPerAgent };
    if (!found) return unreadableKeys({ agentId, fields, optedIn: keys()[agentId] ?? [] }, limit);
    return savedKeysFrom({ agentId, fields, found }, { policy: savedPolicy, ...limit });
  }

  function unresolved({ agentId, names, present }: { agentId: string; names: readonly string[]; present: (name: string) => boolean }) {
    return names.map(name => diagnostic({ code: present(name) ? 'PROVIDER_ENV_INVALID_VALUE' : 'PROVIDER_ENV_UNSET', agentId, name }, { max: policy.maxNamesPerAgent }));
  }

  async function resolveFor(agentIds: readonly string[] | undefined, selected: { tables: ProviderKeyTables; keys: CliProviderKeys },
    providerId?: string): Promise<ProviderEnvResolution> {
    const selection = normalizedSelection({ keys: selected.keys, agentIds }, { policy, isKnownAgent: optional.isKnownAgent });
    const savedAgents = optional.savedKeys ? Object.keys(tables) : [];
    const ids = [...new Set(agentIds ?? [...Object.keys(selection.names), ...savedAgents])];
    const saved = new Map(await Promise.all(ids.map(async id => [id, await savedFor(id, selected.tables, providerId)] as const)));
    const pending = ids.map(agentId => {
      const { values, withheld } = saved.get(agentId)!;
      return { agentId, names: (selection.names[agentId] ?? []).filter(name => !(name in values) && !withheld.has(name)) };
    });
    const opted = await readOptedIn([...new Set(pending.flatMap(entry => entry.names))], { loginShell, baseEnv: required.baseEnv, source: optional.source, observability: optional.observability });
    const values: Record<string, Record<string, string>> = {};
    const fingerprints: Record<string, string> = {};
    const diagnostics = selection.diagnostics.filter(item => !(item.name && item.name in (saved.get(item.agentId)?.values ?? {})));
    for (const { agentId, names } of pending) {
      const env = withProviderKeyAliases({ env: { ...pickValues({ env: opted.values, names }), ...saved.get(agentId)!.values }, keys: selected.tables[agentId] });
      if (Object.keys(env).length || selection.names[agentId]) values[agentId] = env;
      fingerprints[agentId] = fingerprintOf({ agentId, env });
      diagnostics.push(...saved.get(agentId)!.diagnostics, ...unresolved({ agentId, names: names.filter(name => !(name in env)), present: opted.present }));
    }
    return { values, diagnostics, ...(optional.savedKeys ? { fingerprints } : {}) };
  }

  function assertCredentials(diagnostics: ProviderEnvDiagnostic[]) {
    const [first, ...others] = diagnostics;
    if (first) throw new ProviderEnvError({ diagnostics: [first, ...others] });
  }

  async function credentialEnv({ agentId, providerId }: { agentId: string; providerId?: string }, { strict = false }: { strict?: boolean } = {}) {
    const selected = providerId === undefined ? { tables, keys: keys() } : selectProvider({ agentId, providerId }, tables, keys());
    const resolution = await resolveFor([agentId], selected, providerId);
    const env = { ...resolution.values[agentId] };
    const diagnostics = [...resolution.diagnostics];
    if (providerId !== undefined && !diagnostics.length) {
      const missing = missingKey(agentId, selected.tables, env);
      if (missing) diagnostics.push(missing);
    }
    if (strict) assertCredentials(diagnostics);
    const fingerprint = resolution.fingerprints?.[agentId];
    return { env, diagnostics, ...(fingerprint ? { fingerprint } : {}) };
  }

  return {
    policy,
    resolve: (_required = {}, { agentIds } = {}) => resolveFor(agentIds, { tables, keys: keys() }),
    credentialEnv,
    async childEnv({ hostEnv, ...target }, childOptional = {}) {
      const resolved = await credentialEnv(target, childOptional);
      return { ...resolved, env: { ...withoutCredentialEnv({ env: hostEnv }, { policy }), ...resolved.env } };
    },
  };
}
export * from './shared-provider-keys.js';
export { providerVaultRecords } from './provider-vault.js';
