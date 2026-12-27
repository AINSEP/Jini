import { readAgentBehaviorSettings, type SettingsRepoPort } from '@jini-ai/core/settings';
/**
 * @module terminal-session
 *
 * Interactive-terminal session manager: the `@jini-ai/daemon`-side wiring for
 * OD's `apps/daemon/src/terminals.ts` + `apps/daemon/src/routes/terminal.ts`
 * (see `ADS-memory/reports/proposals/PROP-http-route-packs-terminal-pty-2026-07-21.md`
 * for the full design discussion this module implements a specific decision
 * from). The generic ring-buffer/coalescing/SSE-agnostic session engine
 * already exists as `@jini-ai/platform`'s `terminal.ts` (ported 2026-07-18,
 * before this task) — this module does **not** reimplement that. It adds
 * exactly the three things that engine deliberately left to a caller:
 *
 * 1. **A host-built `TerminalService`.** The manager is handed its service and
 *    builds none: the service, its PTY loader and its tuning options (buffer
 *    sizes, flush timing, TTL, shutdown grace) are the host's, so this package
 *    imports no platform implementation and no PTY library. The native adapter
 *    lives at `@jini-ai/server/adapters/node-pty`; the host opts in by passing
 *    `loadSpawnPty: () => loadRealSpawnPty({})` where it builds the service.
 *
 * 2. **Session-token gating.** The proposal's blocker was that a
 *    *session-scoped* dangerous capability (once a shell is spawned, every
 *    subsequent `stdin` write is arbitrary unaudited input for the
 *    session's lifetime) does not fit `ToolExecutor`'s call-scoped shape.
 *    The resolved design: `ToolExecutor.execute('terminal.create', ...)`
 *    (via {@link createTerminalToolRegistrations}) is the one full
 *    deny-by-default gated call — it authorizes *creating* a session.
 *    Every subsequent `write`/`resize`/`kill`/`attach` call against that
 *    session id is validated by a lighter, still-explicit check: this
 *    module records which `Principal` created each session at `create()`
 *    time, and every later call verifies the calling principal matches,
 *    denying (as a `'not-found'` result, never a distinguishable "forbidden"
 *    — see {@link checkOwnership}'s doc for why) otherwise. This is not
 *    "the session id is unguessable therefore secure" — it is a real,
 *    per-call identity check, independent of how hard the id is to guess.
 *
 * 3. **The kill/stdin/resize race fix.** OD's origin (and `@jini-ai/platform`'s
 *    faithful port of it) has no lock between a `kill` and a concurrent
 *    `write`/`resize` on the same session id: `kill()` only *requests* the
 *    real OS process die (sends `SIGTERM`) — the session's `status` does not
 *    flip to `'exited'` until the pty's own `onExit` callback fires,
 *    asynchronously, once the real process actually dies. A `write`/`resize`
 *    processed in that window still observes `status: 'running'` and still
 *    reaches the real pty. This module closes that window with its own
 *    immediate, lock-protected `killed` flag (see {@link runExclusive} and
 *    the `write`/`resize`/`kill` implementations below): once a `kill` call
 *    has run its own critical section, any `write`/`resize` queued behind it
 *    for the same session id sees `killed: true` and is rejected — it never
 *    depends on the real process having actually exited yet.
 */
import type { Principal, ToolPolicy, ToolRegistration } from '@jini-ai/core';
import { isNonArrayRecord, withoutUndefined } from '@jini-ai/core/records';
import {
  type TerminalService,
  type TerminalSessionState,
  type CreateTerminalOptions,
  type TerminalSseSink,
} from '@jini-ai/core/contracts/runtime';


/** The `ToolRegistry` id `terminal.create` executes through — see module doc §2. */
export interface TerminalToolSettings {
  readonly repo: SettingsRepoPort;
  readonly workspaceId: string;
}

export const TERMINAL_CREATE_TOOL_ID = 'terminal.create';

/**
 * Deny-by-default `ToolPolicy` for `terminal.create`. Spawning an interactive
 * shell is not one bounded operation but an open-ended session, reachable over
 * HTTP, so a host must explicitly opt in with its own policy rather than
 * getting a working shell spawner for free merely by registering the tool.
 */
export const denyAllTerminalCreatePolicy: ToolPolicy = {
  authorize: () => 'deny',
};

/** The shared terminal state plus the caller's resource scope; explicit projection keeps internal fields private. */
export interface TerminalSessionInfo extends TerminalSessionState {
  readonly resourceRef: string | null;
}

function toSessionInfo({ session, resourceRef }: { session: TerminalSessionState; resourceRef: string | null }): TerminalSessionInfo {
  return {
    id: session.id,
    resourceRef,
    cwd: session.cwd,
    shell: session.shell,
    cols: session.cols,
    rows: session.rows,
    status: session.status,
    createdAt: session.createdAt,
    updatedAt: session.updatedAt,
    exitCode: session.exitCode,
    signal: session.signal,
  };
}

export interface CreateTerminalSessionOptions extends Readonly<Pick<CreateTerminalOptions, 'cwd' | 'cols' | 'rows' | 'shell'>> {
  /** Opaque grouping/scoping reference (e.g. what `@jini-ai/http-kit`'s `workspace-root.ts` resolved `cwd` from) — tracked by this module only, never forwarded to `@jini-ai/platform`. */
  readonly resourceRef?: string | null;
}

export interface TerminalSessionListFilter {
  readonly resourceRef?: string;
}

export type TerminalSessionAccessResult =
  | { readonly status: 'not-found' }
  | { readonly status: 'ok'; readonly session: TerminalSessionInfo };

/**
 * Result of a `write`/`resize`/`kill` call. `'not-found'` covers both "no
 * such session" and "this session belongs to a different principal" —
 * identically, never distinguishably — see {@link checkOwnership}'s doc.
 * `'ok'` with `ok: false` covers a session that exists and is owned by the
 * caller but could not actually perform the action (already exited, killed
 * by a racing call, or the underlying pty call itself failed) — mirroring
 * `@jini-ai/platform`'s own `write`/`resize`/`kill` boolean-return contract.
 */
export type TerminalSessionActionResult =
  | { readonly status: 'not-found' }
  | { readonly status: 'ok'; readonly ok: boolean; readonly session: TerminalSessionInfo | null };

export type TerminalSessionAttachResult = 'attached' | 'ended' | 'not-found';

export interface TerminalSessionManager {
  /** The one call gated through `ToolExecutor` (see module doc §2) — this method is what `createTerminalToolRegistrations`'s handler calls, never invoked directly by a route. */
  create(args: { readonly principal: Principal; readonly options: CreateTerminalSessionOptions }): Promise<TerminalSessionInfo>;
  get(args: { readonly principal: Principal; readonly id: string }): TerminalSessionAccessResult;
  /** Sessions the given principal owns, optionally narrowed by `resourceRef`. Never returns another principal's sessions. */
  list(args: { readonly principal: Principal }, optionalArgs?: { readonly filter?: TerminalSessionListFilter }): readonly TerminalSessionInfo[];
  write(args: { readonly principal: Principal; readonly id: string; readonly input: string }): Promise<TerminalSessionActionResult>;
  resize(args: { readonly principal: Principal; readonly id: string; readonly cols: number; readonly rows: number }): Promise<TerminalSessionActionResult>;
  kill(args: { readonly principal: Principal; readonly id: string }, optionalArgs?: { readonly signal?: string }): Promise<TerminalSessionActionResult>;
  /** Replays scrollback after `lastEventId` and attaches `sink` for live output — ownership-checked the same as `write`/`resize`/`kill`, since reading a session's output is exactly as sensitive as writing to it. */
  attach(args: { readonly principal: Principal; readonly id: string; readonly lastEventId: number; readonly sink: TerminalSseSink }): TerminalSessionAttachResult;
  /** No ownership check: removing a sink that was never attached (e.g. a foreign/unknown id) is already a safe no-op at the `@jini-ai/platform` layer, and detach carries no capability of its own. */
  detach(args: { readonly id: string; readonly sink: TerminalSseSink }): void;
  shutdownActive(options?: { graceMs?: number }): Promise<void>;
}

export interface CreateTerminalSessionManagerRequired {
  /** The host's session service; the manager wraps it with ownership checks and the kill/write/resize lock and never builds one. */
  readonly terminalService: TerminalService;
}

interface SessionMetadata {
  readonly principalId: string;
  readonly resourceRef: string | null;
  killed: boolean;
}

/**
 * Serializes calls made for the same `id` through a per-id promise chain
 * (matching this codebase's `oauth-tokens.ts` `withLock` precedent), so a
 * `kill` and a concurrent `write`/`resize` against the same session never
 * interleave — see module doc §3. Self-cleans `locks` once a chain becomes
 * uncontended, so the map does not grow unbounded across a long-lived
 * daemon process's many short-lived terminal sessions.
 */
async function runExclusive<T>(locks: Map<string, Promise<unknown>>, id: string, fn: () => T): Promise<T> {
  const prior = locks.get(id) ?? Promise.resolve();
  const task = prior.catch(() => undefined).then(fn);
  locks.set(id, task);
  try {
    return await task;
  } finally {
    if (locks.get(id) === task) locks.delete(id);
  }
}

function createTerminalSessionData(terminalService: TerminalService) {
  const metadata = new Map<string, SessionMetadata>();
  const locks = new Map<string, Promise<unknown>>();
  return { terminalService, metadata, locks };
}

function createTerminalSessionReader(state: ReturnType<typeof createTerminalSessionData>) {
  const { terminalService, metadata } = state;
  /**
   * Looks up `id`, pruning this module's own metadata if the underlying
   * `@jini-ai/platform` service has already reaped it (past its TTL) — bounds
   * `metadata`'s growth to "until the next access attempt after expiry"
   * rather than tracking every session forever.
   */
  function checkOwnership(
    principal: Principal,
    id: string,
  ): { session: TerminalSessionState; meta: SessionMetadata } | null {
    const session = terminalService.get(id);
    if (!session) {
      metadata.delete(id);
      return null;
    }
    const meta = metadata.get(id);
    // A session with no metadata (should not happen for anything created through this manager)
    // or a mismatched principal is reported identically to "does not exist" — never a
    // distinguishable "forbidden" — so this surface cannot be used to enumerate another
    // principal's session ids. Matches OD's own `resolveSession`: a foreign session id was
    // already a 404, not a 403.
    if (!meta || meta.principalId !== principal.id) return null;
    return { session, meta };
  }

  function get({ principal, id }: { readonly principal: Principal; readonly id: string }): TerminalSessionAccessResult {
    const found = checkOwnership(principal, id);
    return found ? { status: 'ok', session: toSessionInfo({ session: found.session, resourceRef: found.meta.resourceRef }) } : { status: 'not-found' };
  }

  function list({ principal }: { readonly principal: Principal }, { filter = {} }: { readonly filter?: TerminalSessionListFilter } = {}): readonly TerminalSessionInfo[] {
    const result: TerminalSessionInfo[] = [];
    for (const session of terminalService.list()) {
      const meta = metadata.get(session.id);
      const visible = meta !== undefined && meta.principalId === principal.id
        && (filter.resourceRef === undefined || meta.resourceRef === filter.resourceRef);
      if (visible) result.push(toSessionInfo({ session, resourceRef: meta.resourceRef }));
    }
    return result;
  }

  /** Snapshots the current session (or null if it has meanwhile vanished) for an action result — shared by `write`/`resize`/`kill`. */
  function currentSnapshot(id: string, resourceRef: string | null): TerminalSessionInfo | null {
    const session = terminalService.get(id);
    return session ? toSessionInfo({ session, resourceRef }) : null;
  }
  return { checkOwnership, get, list, currentSnapshot };
}

function createTerminalSessionActions(state: ReturnType<typeof createTerminalSessionData>, reader: ReturnType<typeof createTerminalSessionReader>) {
  const { terminalService, metadata, locks } = state;
  const { checkOwnership, currentSnapshot } = reader;
  /** Shared write/resize path: ownership check, then the per-session lock, then the killed flag. */
  async function unlessKilled(principal: Principal, id: string, act: () => boolean): Promise<TerminalSessionActionResult> {
    const found = checkOwnership(principal, id);
    if (!found) return { status: 'not-found' };
    return runExclusive(locks, id, () => {
      // Re-read (not reuse `found.meta`) so a `kill` that ran its own critical section between
      // this call's ownership check and lock acquisition is observed — see module doc §3.
      const meta = metadata.get(id);
      if (!meta || meta.killed) {
        return { status: 'ok' as const, ok: false, session: currentSnapshot(id, meta?.resourceRef ?? null) };
      }
      const ok = act();
      return { status: 'ok' as const, ok, session: currentSnapshot(id, meta.resourceRef) };
    });
  }

  async function write({ principal, id, input }: { readonly principal: Principal; readonly id: string; readonly input: string }): Promise<TerminalSessionActionResult> {
    return unlessKilled(principal, id, () => terminalService.write(id, input));
  }

  async function resize({ principal, id, cols, rows }: { readonly principal: Principal; readonly id: string; readonly cols: number; readonly rows: number }): Promise<TerminalSessionActionResult> {
    return unlessKilled(principal, id, () => terminalService.resize(id, cols, rows));
  }

  async function kill({ principal, id }: { readonly principal: Principal; readonly id: string }, { signal }: { readonly signal?: string } = {}): Promise<TerminalSessionActionResult> {
    const found = checkOwnership(principal, id);
    if (!found) return { status: 'not-found' };
    return runExclusive(locks, id, () => {
      const meta = metadata.get(id);
      // Set the flag before delegating, still inside the lock: any write()/resize() queued
      // behind this call re-reads `meta.killed` once it acquires the lock (see those functions
      // above), so it observes `true` regardless of whether the real OS process has exited yet.
      if (meta) meta.killed = true;
      const ok = terminalService.kill(id, signal);
      return { status: 'ok' as const, ok, session: currentSnapshot(id, meta?.resourceRef ?? null) };
    });
  }
  return { write, resize, kill };
}

function createTerminalSessionTransport(terminalService: TerminalService, checkOwnership: ReturnType<typeof createTerminalSessionReader>["checkOwnership"]) {
  function attach({ principal, id, lastEventId, sink }: { readonly principal: Principal; readonly id: string; readonly lastEventId: number; readonly sink: TerminalSseSink }): TerminalSessionAttachResult {
    const found = checkOwnership(principal, id);
    if (!found) return 'not-found';
    return terminalService.attach(id, lastEventId, sink);
  }

  function detach({ id, sink }: { readonly id: string; readonly sink: TerminalSseSink }): void {
    terminalService.detach(id, sink);
  }

  async function shutdownActive(shutdownOptions?: { graceMs?: number }): Promise<void> {
    await terminalService.shutdownActive(shutdownOptions);
  }
  return { attach, detach, shutdownActive };
}

/**
 * Builds the reference `TerminalSessionManager`: an in-process wrapper
 * around a `@jini-ai/platform` `TerminalService` adding session ownership,
 * the kill/write/resize lock, and (via {@link createTerminalToolRegistrations})
 * `ToolExecutor` gating for creation. See module doc for the full design.
 * Wrapper setup is O(1); session work stays in the host's service.
 */
export function createTerminalSessionManager({ terminalService }: CreateTerminalSessionManagerRequired, _optional: Record<string, never> = {}
): TerminalSessionManager {
  const state = createTerminalSessionData(terminalService);
  const { metadata } = state;
  const reader = createTerminalSessionReader(state);
  const { get, list, checkOwnership } = reader;
  const { write, resize, kill } = createTerminalSessionActions(state, reader);
  const { attach, detach, shutdownActive } = createTerminalSessionTransport(terminalService, checkOwnership);

  async function create({ principal, options: createOptions }: { readonly principal: Principal; readonly options: CreateTerminalSessionOptions }): Promise<TerminalSessionInfo> {
    const session = await terminalService.create({
      cwd: createOptions.cwd,
      ...withoutUndefined({ source: { cols: createOptions.cols, rows: createOptions.rows, shell: createOptions.shell } }),
    });
    const resourceRef = createOptions.resourceRef ?? null;
    metadata.set(session.id, { principalId: principal.id, resourceRef, killed: false });
    return toSessionInfo({ session, resourceRef });
  }

  return { create, get, list, write, resize, kill, attach, detach, shutdownActive };
}

export interface CreateTerminalToolRegistrationsOptions {
  readonly manager: TerminalSessionManager;
  /** Explicit host authorization overrides the user setting. */
  readonly policy?: ToolPolicy;
  /** Shared assistant settings for this host workspace. Without it the tool defaults off. */
  readonly settings?: TerminalToolSettings;
  readonly requiresConfirmation?: boolean;
  readonly timeoutMs?: number;
  /** Include this registration in model discovery. Authorization still applies. */
  readonly exposeToModel?: boolean;
}

export interface TerminalToolRegistrations {
  readonly create: ToolRegistration;
}

/**
 * Builds the `{descriptor, handler, policy}` triple a host registers
 * against `@jini-ai/core`'s `ToolRegistry` so `terminal.create` becomes
 * reachable only via `ToolExecutor.execute(principal, run,
 * 'terminal.create', input)` — never by a route calling
 * `manager.create()` directly, which would bypass authorization and the
 * audit trail (matching `db-ops.ts`'s `createDaemonDbToolRegistrations`
 * precedent).
 */
export function createTerminalToolRegistrations(requiredArgs: Pick<CreateTerminalToolRegistrationsOptions, "manager">, optionalArgs: Omit<CreateTerminalToolRegistrationsOptions, "manager"> = {}
): TerminalToolRegistrations {
  const { manager } = requiredArgs;
  const { settings, requiresConfirmation, timeoutMs, exposeToModel } = optionalArgs;
  const enabled = async ({ principal }: { principal: Principal }) => {
    // A registration without a settings binding retains the original deny-by-default policy.
    if (!settings) return false;
    const behavior = await readAgentBehaviorSettings({ repo: settings.repo,
      scopeContext: { workspaceId: settings.workspaceId, principalId: principal.id } });
    return behavior.allowTerminalTool;
  };
  const userPolicy: ToolPolicy = { authorize: async ({ principal }) => await enabled({ principal }) ? 'allow' : 'deny' };
  const policy = optionalArgs.policy ?? (settings ? userPolicy : denyAllTerminalCreatePolicy);
  const descriptorExtras = withoutUndefined({ source: { requiresConfirmation, timeoutMs } });

  return {
    create: {
      descriptor: {
        id: TERMINAL_CREATE_TOOL_ID,
        purpose: 'Spawn an interactive PTY shell session rooted at a host-authorized working directory.',
        description: `Spawns an interactive shell session (PTY) rooted at a resolved working directory and binds ownership to the calling principal.
Use when: Starting a new interactive terminal session through ToolExecutor authorization so a host or caller can subsequently attach, write, resize, or kill that session by id.
Don't use when: Sending input to, resizing, attaching to, or killing an already-running terminal session (use the terminal session manager's write, resize, attach, or kill methods with the returned session id instead).
Arguments: Pass cwd (required non-empty resolved workspace directory path authorized by the host); optionally pass resourceRef (opaque scoping string or null), cols and rows (terminal dimensions as numbers), and shell (shell executable path or null).
Returns: TerminalSessionInfo {id, resourceRef, cwd, shell, cols, rows, status, createdAt, updatedAt, exitCode, signal}; use id for subsequent session operations.
Side effects: Spawns a live OS shell process in the PTY service and records principal ownership metadata in memory; subsequent write/resize/kill calls against the returned id are validated by principal ownership rather than re-gated through this tool.
Fails when: The terminal setting or the host policy denies execution, input.cwd is missing or empty (Error: "terminal.create: input.cwd must be a non-empty string"), or the underlying TerminalService fails to spawn the PTY.
Keywords: open terminal, start shell session, create pty. Example requests: "Start a new terminal session in the workspace directory." "Open an interactive shell for this project."`,
        inputSchema: {
          type: 'object', additionalProperties: false, required: ['cwd'],
          properties: {
            cwd: { type: 'string', minLength: 1, description: 'The resolved workspace directory authorized by the host.' },
            resourceRef: { type: ['string', 'null'] },
            cols: { type: 'number' },
            rows: { type: 'number' },
            shell: { type: ['string', 'null'] },
          },
        },
        inputExample: { cwd: '/path/to/workspace' },
        ...(exposeToModel === true || settings ? {} : { metadata: { callerScope: 'host-only' } }),
        ...descriptorExtras,
      },
      policy,
      visibleToModel: ({ principal }) => exposeToModel ?? enabled({ principal }),
      handler: async (ctx) => {
        const input = { value: ctx.input };
        const record = isNonArrayRecord(input) ? input.value : {};
        const cwd = record.cwd;
        if (typeof cwd !== 'string' || cwd.length === 0) {
          throw new Error('terminal.create: input.cwd must be a non-empty string');
        }
        const resourceRef = typeof record.resourceRef === 'string' ? record.resourceRef : null;
        const cols = typeof record.cols === 'number' ? record.cols : undefined;
        const rows = typeof record.rows === 'number' ? record.rows : undefined;
        const shell = typeof record.shell === 'string' ? record.shell : null;
        return manager.create({ principal: ctx.principal, options: {
          resourceRef,
          cwd,
          ...withoutUndefined({ source: { cols, rows } }),
          shell,
        } });
      },
    },
  };
}
