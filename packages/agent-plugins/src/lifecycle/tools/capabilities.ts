/**
 * @file Host capabilities a plugin tool receives at invocation, typed as ports: the host supplies
 * every implementation (token store, guarded HTTP, limiter, artifact store) and Jini never names a
 * provider. A per-call session wraps them so that (1) every capability stops working the moment the
 * plugin's tools are revoked, even for a module that kept a reference, and (2) an access token the
 * call obtained can never leave through the tool's result or error text, and (3) capabilities stop
 * working once the call that received them finishes or the user stops it, so a stale reference kept
 * in module scope, or code that ignores abort, cannot act after the call is over. Those gates
 * are `openCapabilityGate`, the ONE gate every session opens (tool calls here; admin-surface actions
 * and bootstrap in `../../admin-surfaces/surface-capabilities.ts`), and `runInCapabilitySession` is
 * the one way a caller runs plugin code inside a session, so each path retires it identically.
 *
 * Trust boundary: plugin code is trusted first-party code running in the host process with the
 * host's own access (it can keep a token it was given, call `globalThis.fetch`, read the environment).
 * Gate (3) is a guard against plugin bugs, not a security boundary. The boundaries that hold are
 * against the model's tool arguments: ref binding (a call reaches only its top-level `connectionRef`),
 * the account frozen at confirmation (host side), and the token scan on results and errors.
 * Third-party executable plugins need a process sandbox first. See README "Trust boundary".
 *
 * Plugin state reaches a tool read-only: the plugin's admin surface writes its settings (for example
 * which of its products are on), and its tools must honor them, but an agent tool never changes them.
 */

/** Options for guarded HTTP; mirrors `@jini-ai/platform`'s guarded fetch, buffered bodies only. */
export interface AgentPluginHttpOptions {
  readonly method?: 'GET' | 'HEAD' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  readonly headers?: Readonly<Record<string, string>>;
  readonly body?: string;
  readonly signal?: AbortSignal;
}

export interface AgentPluginUploadCheckpoint {
  readonly url: string;
  readonly endpoint: string;
  readonly fileRef: string;
}

export type AgentPluginHttpUpload = (required: {
  readonly url: string;
  readonly fileRef: string;
  readonly resume?: AgentPluginUploadCheckpoint;
}, optional?: {
  readonly signal?: AbortSignal;
  readonly headers?: Readonly<Record<string, string>>;
  readonly onProgress?: (progress: {
    readonly bytesSent: number; readonly bytesTotal: number; readonly checkpoint: AgentPluginUploadCheckpoint;
  }) => void | Promise<void>;
}) => Promise<{ readonly checkpoint: AgentPluginUploadCheckpoint; readonly bytesSent: number }>;

/** Mirrors `@jini-ai/http-kit`'s `RateLimitResult`, so a host can pass its limiter straight through. */
export type AgentPluginLimitResult = { readonly allowed: true } | { readonly allowed: false; readonly retryAfterSeconds: number };

export type AgentPluginStateValue = import("@jini-ai/core/contracts/site/agent-plugins-admin-surfaces").AgentPluginStateValue;

export type AgentPluginStateReader = import("@jini-ai/core/contracts/site/agent-plugins-admin-surfaces").AgentPluginStateReader;

export interface AgentPluginToolCapabilities {
  /** Resolves a fresh access token for a connection the host has scoped to this plugin and workspace.
   *  Never a refresh token. The host refuses a connectionRef the calling plugin does not own. */
  readonly connections: { getAccessToken(required: { readonly connectionRef: string }, optional?: Record<string, never>): Promise<string> };
  /** Outbound HTTP through the host's guarded client (allow-list, redirect refusal, deadlines). */
  readonly http: { fetch(required: { readonly url: string }, optional?: AgentPluginHttpOptions): Promise<Response>; upload?: AgentPluginHttpUpload };
  /** Plugin-declared budgets; the host keys and sizes them. */
  readonly limiter: { check(required: { readonly key: string }, optional?: Record<string, never>): Promise<AgentPluginLimitResult> };
  /** Stores a file the run can hand to the user; returns an opaque reference, never a path. Absent
   *  when the host has no artifact store, so a tool checks `capabilities.artifacts` before relying on it. */
  readonly artifacts?: { write(required: { readonly name: string; readonly mediaType: string; readonly content: string | Uint8Array }, optional?: Record<string, never>): Promise<{ readonly artifactRef: string }> };
  /** The SAME store the plugin's admin-surface state writes, keyed by the same plugin and workspace
   *  scope. Read-only here: the session exposes `get` alone whatever object the host passes. */
  readonly state: AgentPluginStateReader;
}

/** Context the host uses to scope capabilities: which plugin, which workspace/principal, which call. */
export interface AgentPluginToolCapabilityScope {
  readonly pluginId: string;
  readonly workspaceId: string;
  readonly principalId?: string;
  readonly effect?: "read" | "write" | "destructive";
  readonly signal?: AbortSignal;
}

/** Host port: builds the capabilities for one call. Called once per invocation. */
export type AgentPluginToolCapabilitiesPort = (required: AgentPluginToolCapabilityScope, optional?: Record<string, never>) => AgentPluginToolCapabilities;

/** One limit for every reader and writer of plugin state; the admin-surface limits reuse it. */
export const PLUGIN_STATE_MAX_KEY_LENGTH = 128;
const STATE_KEY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
export const REVOKED_MESSAGE = 'This plugin tool was disabled; its capabilities are revoked. Re-enable the plugin and retry.';
export const WITHHELD_OUTPUT_MESSAGE = 'The plugin tool result was withheld because it contained a connection credential.';
export const WITHHELD_ERROR_MESSAGE = 'The plugin tool failed and its error was withheld because it contained a connection credential.';
export const CALL_ENDED_MESSAGE = 'This plugin call already finished or was stopped; capabilities kept from it no longer work. Use the capabilities of the current call.';
export const UNDECLARED_CONNECTION_MESSAGE = 'This plugin tool call may only use the connection its connectionRef input names. Nothing was sent. Report this to the plugin author.';

/**
 * Access tokens one plugin obtained, across all of its calls: plugin code that keeps a token in module
 * scope must not be able to return or store it in a later call unseen.
 */
export type IssuedTokenMemory = Set<string>;
/** Newest tokens kept; access tokens are short-lived, so older ones matter less than bounded memory. */
export const ISSUED_TOKEN_MEMORY_LIMIT = 64;

/** The host's one source of token memories, passed to its tool projection AND its admin-surface host. */
export interface IssuedTokenMemories {
  forPlugin(required: { readonly pluginId: string }, optional?: Record<string, never>): IssuedTokenMemory;
}

/**
 * One token memory per plugin, shared by every context that runs that plugin's code: its tools, its
 * surface handlers and their state writes. Why per plugin and not per context or generation: those
 * contexts can share module scope (a common lib module), and Node caches an imported module, so its
 * scope outlives a re-sync; a memory per context or per generation would let a token obtained in one
 * leave through the other. A host creates ONE and passes it to both seams.
 * @complexity O(1) per lookup; space O(plugins * ISSUED_TOKEN_MEMORY_LIMIT).
 */
export function createIssuedTokenMemories(_required: Record<string, never> = {}, _optional: Record<string, never> = {}): IssuedTokenMemories {
  const byPlugin = new Map<string, IssuedTokenMemory>();
  return Object.freeze({
    forPlugin({ pluginId }: { readonly pluginId: string }): IssuedTokenMemory {
      const existing = byPlugin.get(pluginId);
      if (existing !== undefined) return existing;
      const issued: IssuedTokenMemory = new Set();
      byPlugin.set(pluginId, issued);
      return issued;
    },
  });
}

/** Records `token` as newest, dropping the oldest beyond the limit. @complexity O(1) amortized. */
function remember(issued: IssuedTokenMemory, token: string): void {
  issued.delete(token);
  issued.add(token);
  if (issued.size > ISSUED_TOKEN_MEMORY_LIMIT) issued.delete(issued.values().next().value!);
}

/** True when `text` holds any issued token, raw or JSON-escaped. @complexity O(n * t). */
function textMentions(text: string, issued: ReadonlySet<string>): boolean {
  for (const token of issued) if (text.includes(token) || text.includes(JSON.stringify(token).slice(1, -1))) return true;
  return false;
}

/** True when `value` (serialized) mentions any issued token. Unserializable values fail closed.
 * @complexity O(n * t) for serialized size n and t issued tokens (t ≤ ISSUED_TOKEN_MEMORY_LIMIT). */
function mentionsToken(value: unknown, issued: ReadonlySet<string>): boolean {
  if (issued.size === 0) return false;
  let text: string | undefined;
  try { text = JSON.stringify(value); } catch { return true; }
  return text !== undefined && textMentions(text, issued);
}

/**
 * Objects an error scan visits before it gives up and withholds the error. Generous for any real
 * error (a few causes, an `AggregateError` of a few dozen), small enough to bound a hostile graph.
 */
const ERROR_SCAN_NODE_LIMIT = 256;

/**
 * Everything one object can hold a token in: every own property, non-enumerable and symbol-keyed
 * ones too (`message`, `stack`, `cause`, `AggregateError.errors`), plus Map and Set contents.
 * Null when reading it threw (a hostile getter or proxy): the caller fails closed.
 * @complexity O(own properties + entries).
 */
function childrenOf(value: object): unknown[] | null {
  try {
    const own = Reflect.ownKeys(value).map(key => (value as Record<PropertyKey, unknown>)[key]);
    if (value instanceof Map) return [...own, ...value.keys(), ...value.values()];
    return value instanceof Set ? [...own, ...value.values()] : own;
  } catch {
    return null;
  }
}

/**
 * True when any string reachable from `error` mentions an issued token. JSON would miss the
 * non-enumerable `cause` and `AggregateError.errors`, and errors held in plain objects, so this walks
 * the object graph instead, to any depth. It fails closed: an unreadable object, or a graph past
 * `ERROR_SCAN_NODE_LIMIT` objects, counts as mentioning a token.
 * @complexity O(v * t) for v visited values (objects bounded by the node limit) and t issued tokens.
 */
function errorMentionsToken(error: unknown, issued: ReadonlySet<string>): boolean {
  if (issued.size === 0) return false;
  const seen = new Set<object>();
  const pending: unknown[] = [error];
  while (pending.length > 0) {
    const next = scanStep(pending.pop(), issued, seen);
    if (next === true) return true;
    // A loop, not push(...next): a huge array would exceed the engine's argument limit.
    for (const child of next) pending.push(child);
  }
  return false;
}

/** One value of the scan: `true` when it mentions a token or cannot be scanned, else what it holds. */
function scanStep(value: unknown, issued: ReadonlySet<string>, seen: Set<object>): true | readonly unknown[] {
  if (typeof value === 'string') return textMentions(value, issued) || [];
  if (typeof value !== 'object' || value === null || seen.has(value)) return [];
  seen.add(value);
  return (seen.size > ERROR_SCAN_NODE_LIMIT ? null : childrenOf(value)) ?? true;
}

/**
 * The credential scans alone, for plugin answers that need no capabilities (a tool's
 * affected-resources disclosure): `mentionsToken`, and `sanitize` (an error, or a credential-free
 * replacement without `cause`, since the cause may hold the token).
 * @param required.issued - The plugin's token memory (see `createIssuedTokenMemories`).
 * @complexity O(1) to open; the scans are O(scanned size * remembered tokens).
 */
export function openCredentialScan(required: { readonly issued: IssuedTokenMemory }, _optional: Record<string, never> = {}) {
  const { issued } = required;
  return {
    mentionsToken: ({ value }: { readonly value: unknown }): boolean => mentionsToken(value, issued),
    sanitize({ error }: { readonly error: unknown }): unknown {
      return errorMentionsToken(error, issued) ? new Error(WITHHELD_ERROR_MESSAGE) : error;
    },
  };
}

export type AgentPluginCredentialScan = ReturnType<typeof openCredentialScan>;

/**
 * The revocation, lifetime and credential gates every capability session shares: this file's tool
 * session and the admin-surface session (`../../admin-surfaces/surface-capabilities.ts`), so both
 * revoke, retire and scan the same way. One gate per invocation.
 * @param required.isLive - False once the contributing plugin's contributions are revoked.
 * @param required.issued - The plugin's token memory (see `createIssuedTokenMemories`).
 * @param optional.signal - The call's abort signal: once it fires (the user pressed Stop) the call is
 *   over for its capabilities too, even while plugin code that ignores abort keeps running.
 * @returns `guard` (wraps a capability so it refuses once revoked or once the call ended or was stopped), `end`
 * (retires every guarded capability), `noteToken` (records a token the call obtained),
 * `mentionsToken`, and the `release` (result) and `sanitize` (error) gates.
 * @complexity O(1) to open; the scans are O(serialized size * remembered tokens).
 */
export function openCapabilityGate(required: { readonly isLive: () => boolean; readonly issued: IssuedTokenMemory }, optional: { readonly signal?: AbortSignal } = {}) {
  const { isLive, issued } = required;
  const { signal } = optional;
  const ended = new AbortController();
  const lifetime = signal ? AbortSignal.any([signal, ended.signal]) : ended.signal;
  const assertActive = (): void => {
    if (!isLive()) throw new Error(REVOKED_MESSAGE);
    if (lifetime.aborted) throw new Error(CALL_ENDED_MESSAGE);
  };
  return {
    lifetime,
    assertActive,
    guard: <A extends unknown[], R>(call: (...args: A) => Promise<R>) => async (...args: A): Promise<R> => {
      assertActive();
      return call(...args);
    },
    end: (): void => { ended.abort(); },
    noteToken({ token }: { readonly token: string }): string {
      if (token) remember(issued, token);
      return token;
    },
    ...openCredentialScan({ issued }),
    /** The result, unless it mentions a token this plugin obtained. */
    release<T>({ value }: { readonly value: T }): T {
      if (mentionsToken(value, issued)) throw new Error(WITHHELD_OUTPUT_MESSAGE);
      return value;
    },
  };
}

export type AgentPluginCapabilityGate = ReturnType<typeof openCapabilityGate>;

/**
 * Runs one invocation's plugin code inside its session: an error is sanitized, and the session is
 * retired in `finally`, whether the code returned, threw or its result was withheld. Every path that
 * hands plugin code capabilities (tool calls, admin-surface actions, bootstrap) runs through here.
 * @param required.session - The invocation's session (`sanitize` and `end` from its gate).
 * @param required.run - The plugin call; apply `release` inside it when the result must be scanned.
 * @complexity O(1) plus `run` and the error scan.
 */
export async function runInCapabilitySession<T>(
  required: { readonly session: Pick<AgentPluginCapabilityGate, 'sanitize' | 'end'>; readonly run: () => Promise<T> },
  _optional: Record<string, never> = {},
): Promise<T> {
  const { session, run } = required;
  try { return await run(); } catch (error) { throw session.sanitize({ error }); } finally { session.end(); }
}
type ArtifactWriteInput = Parameters<NonNullable<AgentPluginToolCapabilities['artifacts']>['write']>[0];

/** The host capabilities every session wraps the same way: guarded HTTP, limiter and artifacts
 * (artifacts only when the host gives a store: absent stays absent, never a wrapper that throws). @complexity O(1). */
export function guardSharedCapabilities(
  required: { readonly gate: AgentPluginCapabilityGate; readonly host: Pick<AgentPluginToolCapabilities, 'http' | 'limiter' | 'artifacts'> },
  _optional: Record<string, never> = {},
): Pick<AgentPluginToolCapabilities, 'http' | 'limiter' | 'artifacts'> {
  const { gate: { guard }, host } = required;
  const { artifacts } = host;
  return {
    http: Object.freeze({
      // A tool that never touches HTTP still runs on a host that supplies no HTTP capability.
      ...guardUpload({ gate: required.gate, upload: host.http?.upload }),
      fetch: guard((input: { readonly url: string }, options?: AgentPluginHttpOptions) => host.http.fetch(input, options)) }),
    limiter: Object.freeze({ check: guard((input: { readonly key: string }) => host.limiter.check(input)) }),
    ...(artifacts !== undefined && { artifacts: Object.freeze({ write: guard((input: ArtifactWriteInput) => artifacts.write(input)) }) }),
  };
}

type UploadOptions = NonNullable<Parameters<AgentPluginHttpUpload>[1]>;
type UploadProgress = Parameters<NonNullable<UploadOptions['onProgress']>>[0];

function guardUpload({ gate, upload }: { gate: AgentPluginCapabilityGate; upload: AgentPluginHttpUpload | undefined }) {
  if (!upload) return {};
  return { upload: gate.guard((input: Parameters<AgentPluginHttpUpload>[0], options?: Parameters<AgentPluginHttpUpload>[1]) => {
    const signal = options?.signal ? AbortSignal.any([options.signal, gate.lifetime]) : gate.lifetime;
    const scoped = {
      ...options, signal, verifyActive: gate.assertActive,
      // Also guard host-supplied implementations that report progress between chunks.
      onProgress: gate.guard(async (progress: UploadProgress) => options?.onProgress?.(progress)),
    };
    return upload(input, scoped);
  }) } satisfies { upload: AgentPluginHttpUpload };
}

/** The key shape every plugin state call shares, so a key never reaches the host as a path or a scope. */
export function checkedStateKey(required: { readonly key: unknown }, _optional: Record<string, never> = {}): string {
  const { key } = required;
  if (typeof key !== 'string' || !STATE_KEY_PATTERN.test(key)) throw new Error(`A settings key must be a short name of at most ${PLUGIN_STATE_MAX_KEY_LENGTH} characters.`);
  return key;
}

/**
 * The read-only state view a session hands out: `get` alone, the key checked and passed on by itself
 * (so plugin code cannot add a scope the host might honor), revoked with the session's gate.
 * @complexity O(1) plus the key check.
 */
export function guardStateReader(required: { readonly gate: AgentPluginCapabilityGate; readonly state: AgentPluginStateReader }, _optional: Record<string, never> = {}): AgentPluginStateReader {
  const { gate, state } = required;
  return Object.freeze({ get: gate.guard(({ key }: { readonly key: string }) => state.get({ key: checkedStateKey({ key }) })) });
}

/**
 * Opens the capability session for one tool call.
 * @param required.capabilities - The host's capabilities for this call.
 * @param required.isLive - False once the contributing plugin's tools are revoked.
 * @param required.issued - The plugin's token memory, shared by all its calls and its surface handlers.
 * @param required.connections - The call's declared connections (`callConnections`); a token for any
 *   other ref is refused before the host is asked, so plugin code cannot reach a connection the call
 *   (and its confirmation card) did not name. Empty means the call gets no token at all.
 * @param optional.signal - The call's abort signal; see `openCapabilityGate`.
 * @returns Wrapped capabilities plus `release` (result gate), `sanitize` (error gate) and `end`; run the
 *   call with `runInCapabilitySession` so `end` always runs when it finishes.
 * @complexity O(1) to open; gates are O(serialized size); a token request is O(c) declared connections.
 */
export function openCapabilitySession(
  required: { readonly capabilities: AgentPluginToolCapabilities; readonly isLive: () => boolean; readonly issued: IssuedTokenMemory; readonly connections: readonly string[] },
  optional: { readonly signal?: AbortSignal } = {},
) {
  const { capabilities: host, isLive, issued, connections } = required;
  const gate = openCapabilityGate({ isLive, issued }, optional);
  const capabilities: AgentPluginToolCapabilities = Object.freeze({
    connections: Object.freeze({ getAccessToken: gate.guard(async (input: { readonly connectionRef: string }) => {
      // Read once: plugin code may pass a getter, so the ref checked must be the very value forwarded.
      const { connectionRef } = input;
      if (!connections.includes(connectionRef)) throw new Error(UNDECLARED_CONNECTION_MESSAGE);
      return gate.noteToken({ token: await host.connections.getAccessToken({ connectionRef }) });
    }) }),
    ...guardSharedCapabilities({ gate, host }),
    state: guardStateReader({ gate, state: host.state }),
  });
  return { capabilities, release: gate.release, sanitize: gate.sanitize, end: gate.end };
}
