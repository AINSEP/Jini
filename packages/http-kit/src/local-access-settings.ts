import {
  definePack, ToolInputError, type ToolExecutionContext, type ToolExecutionOptions,
  type ToolPolicy, type ToolRegistration,
} from '@jini-ai/core';
import { z } from 'zod';
import { localAccessMode, type LocalAccessMode, type LocalAccessSecretStore } from './local-access-policy.js';
import type { LocalAccessModeStore } from './local-access-adapters.js';

export interface LocalAccessApproval {
  ctx: ToolExecutionContext;
  risk: 'write';
  mode: 'open';
  previous: 'locked';
  requiresConfirmation: true;
}

export interface LocalAccessModeOptions {
  /** Explicit compatibility setting for hosts without local agents. Defaults to locked. */
  initialMode?: LocalAccessMode;
  /** Separate trusted storage survives edits to the ordinary settings file across restarts. */
  checkpoint?: { read(): unknown; write(change: { mode: LocalAccessMode }): void };
  /** As with protected settings, only the host's authenticated approval card may return true. */
  confirmUnlock?: (request: LocalAccessApproval, options?: ToolExecutionOptions) => Promise<boolean>;
}

const settingsErrors = {
  INVALID_MODE: 'Local access mode must be open or locked.',
  INVALID_GET: 'Reading local access takes no arguments.',
  INVALID_SET: 'Changing local access requires only mode, either open or locked.',
  APPROVAL_REQUIRED: 'Opening locked local access requires explicit human approval.',
  APPROVAL_STALE: 'The unlock request was cancelled or superseded. Request fresh approval.',
} as const;

function failure(code: keyof typeof settingsErrors) {
  return Object.assign(new ToolInputError({ message: settingsErrors[code] }), { code });
}

function readMode(value: unknown) {
  const parsed = localAccessMode.safeParse(value);
  if (!parsed.success) throw failure('INVALID_MODE');
  return parsed.data;
}

type Invocation = { ctx: ToolExecutionContext; options?: ToolExecutionOptions };

async function approve({ config, invocation }: { config: LocalAccessModeOptions; invocation: Invocation | undefined }) {
  if (!invocation || !config.confirmUnlock) throw failure('APPROVAL_REQUIRED');
  const { ctx, options } = invocation;
  const confirmed = await config.confirmUnlock({
    ctx, risk: 'write', mode: 'open', previous: 'locked', requiresConfirmation: true,
  }, options);
  if (confirmed !== true) throw failure('APPROVAL_REQUIRED');
  return ctx.signal;
}

/** An editable settings file can tighten access. Only an authenticated decision can relax it. */
export function createLocalAccessModeStore(config: LocalAccessModeOptions = {}) {
  const saved = config.checkpoint?.read();
  let mode: LocalAccessMode = readMode(saved === undefined ? config.initialMode ?? 'locked' : saved);
  let revision = 0;
  const listeners = new Set<(mode: LocalAccessMode) => void>();

  function commit(next: LocalAccessMode) {
    // A repeated lock also invalidates an outstanding card for an earlier request.
    revision++;
    if (next === mode) return mode;
    config.checkpoint?.write({ mode: next });
    mode = next;
    for (const listener of listeners) listener(mode);
    return mode;
  }

  return {
    get: () => mode,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    async set(change: { mode: LocalAccessMode }, invocation?: Invocation) {
      const next = readMode(change.mode);
      if (mode === 'locked' && next === 'open') {
        const before = revision;
        const signal = await approve({ config, invocation });
        if (signal.aborted || before !== revision) throw failure('APPROVAL_STALE');
      }
      return commit(next);
    },
    observeDisk(value: unknown) {
      return readMode(value) === 'locked' ? commit('locked') : mode;
    },
  } satisfies LocalAccessModeStore & { observeDisk(value: unknown): LocalAccessMode };
}

export interface LocalAccessToolOptions {
  modes: ReturnType<typeof createLocalAccessModeStore>;
  policy: ToolPolicy;
  origin: string;
  secret: LocalAccessSecretStore;
  /** Public label for the trusted shell view that displays this launch's MCP token. */
  tokenLocation: string;
  deliverToShell(result: { 'Set-Cookie': string; tokenLocation: string }): void;
}

const getInput = z.strictObject({});
const setInput = z.strictObject({ mode: localAccessMode });

function registrations(deps: LocalAccessToolOptions): ToolRegistration[] {
  const { modes, policy, tokenLocation } = deps;
  return [{
    descriptor: {
      id: 'settings.local_access.get',
      purpose: 'Read the current local access mode (open or locked).',
      description:
        'Read the current local access mode.\n' +
        'Use when: You need to check whether local access to this host is currently open or locked.\n' +
        'Don\'t use when: You want to lock or unlock local access — use settings.local_access.set instead.\n' +
        'Arguments: None. Pass {} or omit input; any properties are refused.\n' +
        'Returns: { mode } where mode is "open" or "locked".\n' +
        'Side effects: None — read-only; changes no settings and touches no credentials.\n' +
        'Fails when: Throws ToolInputError with code INVALID_GET ("Reading local access takes no arguments.") when input is not an empty object.',
      metadata: {
        search: {
          keywords: 'local access status locked open security mode check',
          queries: ['Is local access currently locked or open?', 'Check the local access security setting.'],
        },
      },
      inputSchema: z.toJSONSchema(getInput), readOnly: true, sideEffects: 'none',
    },
    policy,
    handler: async ({ input }) => {
      if (!getInput.safeParse(input).success) throw failure('INVALID_GET');
      return { mode: modes.get() };
    },
  }, {
    descriptor: {
      id: 'settings.local_access.set',
      purpose: 'Lock local access or request human approval to open it.',
      description:
        'Lock local access or request human approval to open it.\n' +
        'Use when: The user wants to lock local access to require authentication, or unlock it to open mode after explicit human confirmation.\n' +
        'Don\'t use when: You only want to check the current mode — use settings.local_access.get instead.\n' +
        'Arguments: mode is required and must be "open" or "locked". No additional properties are accepted.\n' +
        'Returns: { mode } when set to "open", or { mode, tokenLocation } when set to "locked", naming the shell view that displays the launch MCP token.\n' +
        'Side effects: Locking delivers the HTTP-only session cookie to the host shell and saves mode "locked" to the trusted checkpoint without exposing the secret in tool output. Opening from "locked" prompts for explicit human approval and saves mode "open" only if confirmed.\n' +
        'Fails when: Throws ToolInputError with code INVALID_SET ("Changing local access requires only mode, either open or locked."), INVALID_MODE ("Local access mode must be open or locked."), APPROVAL_REQUIRED ("Opening locked local access requires explicit human approval.") when confirmation is unavailable or declined, or APPROVAL_STALE ("The unlock request was cancelled or superseded. Request fresh approval.") if aborted or superseded while waiting.',
      metadata: {
        search: {
          keywords: 'lock local access unlock open mode security require token',
          queries: ['Lock local access so a token is required.', 'Unlock local access back to open mode.'],
        },
      },
      inputSchema: z.toJSONSchema(setInput), readOnly: false, sideEffects: 'mutates-durable-state',
    },
    policy,
    handler: async (ctx, options = {}) => {
      const parsed = setInput.safeParse(ctx.input);
      if (!parsed.success) throw failure('INVALID_SET');
      if (parsed.data.mode === 'locked') {
        // Deliver before switching so a shell delivery failure cannot strand the user.
        // Keep the HTTP-only credential outside agent-visible output and execution history.
        deps.deliverToShell({ 'Set-Cookie': deps.secret.cookie({ origin: deps.origin }), tokenLocation });
      }
      const mode = await modes.set(parsed.data, { ctx, options });
      return mode === 'locked' ? { mode, tokenLocation } : { mode };
    },
  }];
}

export function createLocalAccessPack(deps: LocalAccessToolOptions) {
  return definePack({ name: 'local-access', deps: [], services: () => deps }, {
    tools: ({ services }) => registrations(services),
  });
}
