import { ToolInputError, type ToolRegistration } from '@jini-ai/core';
import type { NativeCapabilities } from '@jini-ai/core/contracts/agents';
import type { AlwaysOnSource } from './agent-executor/live-chat/setting.js';

const CAPABILITY_KEYS = ['shell', 'fileWrite', 'userMcp', 'subagents', 'userSettings', 'web', 'workflows', 'loginEnvironment'] as const;
const SETTING_KEYS = ['enabled', ...CAPABILITY_KEYS] as const;
// JSON escaping can require six bytes per character; these bounds leave room for all fixed facts.
const SCALAR_LIMITS = { agentId: 96, model: 80, effort: 32 } as const;
type SettingKey = typeof SETTING_KEYS[number];
type SettingSource = 'site' | 'byAgent' | 'default' | 'host_locked';
export interface ChatSettingsSnapshot {
  agent: string; model: string | null; effort: string | null;
  enabled: boolean; capabilities: NativeCapabilities;
  sources: Record<SettingKey, SettingSource>;
  source: 'provided' | 'provided+personal'; isolation: 'none' | 'no-client' | 'perRun';
  verdict: 'RUN' | 'ASK' | 'SETUP'; keys: SettingKey[]; reason?: string;
  toolIds: string[]; servers: { id: string; host: string }[]; truncated: boolean;
  /** The chat's resolved "Always on" value and where it came from; absent when the host has no live chats. */
  alwaysOn?: { value: boolean; source: AlwaysOnSource };
}
export interface ChatSettingsSnapshotInput {
  agentId: string; model?: string; effort?: string;
  permissions: { enabled: boolean; capabilities: Partial<NativeCapabilities> };
  sourceByKey?: Partial<Record<SettingKey, SettingSource>>;
  plan: { verdict: 'RUN' | 'ASK' | 'SETUP'; loadsOwn?: boolean; keys?: readonly string[]; reason?: string };
  isolation: 'none' | 'no-client' | 'perRun'; toolIds?: readonly string[];
  servers?: readonly { id: string; transport: string; url?: string; host?: string }[];
  alwaysOn?: { value: boolean; source: AlwaysOnSource } | undefined;
}

/** A server's parsed hostname is the only address data exposed; stdio reveals no command or args.
 * @complexity O(u) for URL length; pure. @overallScore 100 */
function serverHost(server: { transport: string; url?: string; host?: string }): string {
  if (server.transport === 'stdio') return 'local command';
  if (server.host === 'local command') return 'local command';
  try { return new URL(server.host ? `https://${server.host}` : server.url ?? '').hostname; } catch { return 'unknown'; }
}

/** Append one public inventory record only if the whole UTF-8 snapshot stays within 2 KiB.
 * The candidate is rolled back on overflow; callers stop immediately. @complexity O(2048).
 * @overallScore 100 */
function appendWithinBound<T>(snapshot: ChatSettingsSnapshot, list: T[], item: T): boolean {
  list.push(item);
  if (Buffer.byteLength(JSON.stringify(snapshot), 'utf8') <= 2048) return true;
  list.pop(); snapshot.truncated = true; return false;
}

/** Detect bounded launch text so the public flag describes scalar and inventory truncation.
 * @complexity O(1), three fixed scalar fields. @overallScore 100 */
function launchScalarsTruncated(required: ChatSettingsSnapshotInput, _optional: Record<string, never> = {}): boolean {
  return (Object.keys(SCALAR_LIMITS) as (keyof typeof SCALAR_LIMITS)[]).some(key => (required[key]?.length ?? 0) > SCALAR_LIMITS[key]);
}

/** Explicit projection of one launch's facts; never accepts configs, credentials or personal lists.
 * Identifiers are bounded, URLs become hostnames, inventory overflow is labelled. No I/O.
 * @param required The host-gated permissions and planner decision used for this launch.
 * @returns A detached snapshot whose serialized UTF-8 body is at most 2 KiB.
 * @complexity O(2048) output space; processes only the inventory prefix that fits.
 * @overallScore 100
 * @example createChatSettingsSnapshot({agentId:'claude', permissions, plan, isolation:'none'}, {});
 */
export function createChatSettingsSnapshot(required: ChatSettingsSnapshotInput, _optional: Record<string, never> = {}): ChatSettingsSnapshot {
  const snapshot: ChatSettingsSnapshot = {
    agent: required.agentId.slice(0, SCALAR_LIMITS.agentId), model: required.model?.slice(0, SCALAR_LIMITS.model) ?? null, effort: required.effort?.slice(0, SCALAR_LIMITS.effort) ?? null,
    enabled: required.permissions.enabled,
    capabilities: Object.fromEntries(CAPABILITY_KEYS.map(key => [key, required.permissions.capabilities[key] === true])) as unknown as NativeCapabilities,
    sources: Object.fromEntries(SETTING_KEYS.map(key => [key, required.sourceByKey?.[key] ?? 'default'])) as Record<SettingKey, SettingSource>,
    source: required.plan.loadsOwn === true ? 'provided+personal' : 'provided', isolation: required.isolation,
    verdict: required.plan.verdict, keys: SETTING_KEYS.filter(key => required.plan.keys?.includes(key)),
    toolIds: [], servers: [], truncated: launchScalarsTruncated(required),
  };
  const reason = required.plan.reason;
  if (required.alwaysOn) snapshot.alwaysOn = { value: required.alwaysOn.value, source: required.alwaysOn.source };
  if (reason && ['not_installed', 'not_signed_in', 'host_locked', 'isolation_blocked'].includes(reason)) snapshot.reason = reason;
  appendInventory(snapshot, required);
  return snapshot;
}

/** Bounded inventory projection; no additional config or remote reads. @complexity O(2048).
 * @overallScore 100 */
function appendInventory(snapshot: ChatSettingsSnapshot, required: ChatSettingsSnapshotInput): void {
  for (const id of required.toolIds ?? []) if (!appendWithinBound(snapshot, snapshot.toolIds, id.slice(0, 128))) break;
  for (const server of required.servers ?? []) if (!appendWithinBound(snapshot, snapshot.servers, { id: server.id.slice(0, 96), host: serverHost(server).slice(0, 253) })) break;
}

/** Register the argument-free, card-free read for the invoking authenticated run and principal.
 * The host lookup must return nothing for foreign principals, missing snapshots and terminal runs.
 * @param required.readSnapshot Existing authenticated run-scoped snapshot lookup; performs no config reads.
 * @returns A read-only registration; caller-supplied run/site/principal selectors are rejected.
 * @throws ToolInputError for arguments or an unavailable run snapshot.
 * @complexity O(1), one snapshot lookup, output bounded by createChatSettingsSnapshot.
 * @overallScore 100
 * @example registry.register(createChatSettingsGetRegistration({readSnapshot}, {}));
 */
export function createChatSettingsGetRegistration(required: {
  readSnapshot(input: { runId: string; principalId: string }): ChatSettingsSnapshot | undefined;
}, _optional: Record<string, never> = {}): ToolRegistration {
  return {
    descriptor: {
      id: 'chat_settings_get',
      purpose: 'Read this chat run’s effective agent settings, capabilities, isolation mode, and admitted tools.',
      description: `Reads this active run's launch snapshot of effective agent tool settings, capabilities, isolation mode, planner verdict, and admitted tools and servers.
Use when: You need to explain your own current permissions, model, capabilities, live-chat always-on setting, or which tools and MCP server hostnames are admitted in this chat run.
Don't use when: You want to read or edit workspace or site settings (use settings_get_effective, settings_get_raw, or settings_set_value instead) or read server logs (use system_read_server_logs instead).
Arguments: Takes no arguments (empty object {} or omitted). Extra properties and non-object inputs are rejected.
Returns: { agent, model, effort, enabled, capabilities, sources, source, isolation, verdict, keys, reason?, toolIds, servers: [{ id, host }], truncated, alwaysOn?: { value, source } } bounded to 2 KiB UTF-8 JSON; truncated is true if agent, model, or effort was clipped, or an inventory entry would have exceeded the snapshot budget. Individual inventory identifiers and hostnames have separate length limits.
Side effects: None; read-only. Reads only the in-memory run snapshot and exposes no credentials, configs, or stdio command arguments.
Fails when: Arguments are supplied or the run snapshot is missing or has ended (ToolInputError), or the run policy denies access for a foreign principal or unavailable snapshot.
Keywords: chat settings, agent permissions, active tools. Example requests: "what tools and permissions do you have right now?", "which model and settings are active in this chat?"`,
      inputSchema: { type: 'object', properties: {}, additionalProperties: false }, readOnly: true, sideEffects: 'none', requiresConfirmation: false, maxOutputBytes: 2048 },
    policy: { authorize: ({ run, principal }) => required.readSnapshot({ runId: run.id, principalId: principal.id }) ? 'allow' : 'deny' },
    handler: async ctx => {
      if (ctx.input !== undefined && (!ctx.input || typeof ctx.input !== 'object' || Array.isArray(ctx.input) || Object.keys(ctx.input).length !== 0)) throw new ToolInputError({ message: 'chat_settings_get takes no arguments.' });
      const snapshot = required.readSnapshot({ runId: ctx.run.id, principalId: ctx.principal.id });
      if (!snapshot) throw new ToolInputError({ message: 'Chat settings are unavailable for this run.' });
      return snapshot;
    },
  };
}

/** App-scoped settings port shared by host UI and agent tools. */
export interface PersonalCliToolsSettings {
  get(): { enabled: boolean };
  set(input: { enabled: boolean }): Promise<{ enabled: boolean }>;
}

function personalCliEnabled(input: unknown): boolean {
  // Reject extra keys so a tool caller cannot supply another app or user as the target.
  if (!input || typeof input !== 'object' || Object.keys(input).length !== 1 ||
      !('enabled' in input) || typeof input.enabled !== 'boolean') {
    throw new ToolInputError({ message: 'PERSONAL_CLI_TOOLS_INVALID_INPUT: Pass { enabled: boolean }.' });
  }
  return input.enabled;
}

/** Register the ordinary settings read/write tools with the app's existing tool catalog. */
export function createPersonalCliToolsRegistrations(settings: PersonalCliToolsSettings): readonly ToolRegistration[] {
  return [{
    descriptor: {
      id: 'get_personal_cli_tools',
      purpose: 'Read whether this app uses your personal CLI tools, MCP servers, settings and memory.',
      description: `Read the Use personal settings switch for this app.
Use when: The user asks whether the chat can use their personal CLI tools, MCP servers, settings or memory.
Don't use when: The user wants the capabilities of the already-running turn. Use chat_settings_get for that.
Arguments: Pass an empty object or omit the input.
Returns: { enabled }, the app preference for subsequent launches.
Side effects: None.
Fails when: The input contains arguments or the app setting cannot be read.`,
      keywords: 'personal tools, my MCP, my memory, isolate, CLI isolation',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      readOnly: true, sideEffects: 'none', requiresConfirmation: false,
    },
    policy: { authorize: () => 'allow' },
    handler: async ({ input }) => {
      // This app preference does not accept caller-supplied scope selectors.
      if (input !== undefined && (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).length)) {
        throw new ToolInputError({ message: 'PERSONAL_CLI_TOOLS_INVALID_INPUT: Pass an empty object.' });
      }
      return settings.get();
    },
  }, {
    descriptor: {
      id: 'set_personal_cli_tools',
      purpose: 'Turn your personal CLI tools, MCP servers, settings and memory on or off for this app.',
      description: `Change the Use personal settings switch for this app.
Use when: The user asks to stop using personal tools, isolate the CLI, stop using my MCP or my memory, or restore their personal settings.
Don't use when: The user wants to change the permissions of an individual tool or just check the current preference.
Arguments: Pass { enabled }, with false for app-scoped CLI settings and true for personal settings.
Returns: { enabled }, the stored preference for subsequent launches.
Side effects: Persists the app preference. Live chats retire their current process after any active turn and launch with the updated setting on the next turn.
Fails when: enabled is missing or is not a boolean, or the app setting cannot be saved.`,
      keywords: 'personal tools, my MCP, my memory, isolate, CLI isolation',
      inputSchema: { type: 'object', properties: { enabled: { type: 'boolean' } }, required: ['enabled'], additionalProperties: false },
      readOnly: false, sideEffects: 'mutates-durable-state', requiresConfirmation: false,
    },
    policy: { authorize: () => 'allow' },
    handler: async ({ input }) => settings.set({ enabled: personalCliEnabled(input) }),
  }];
}
