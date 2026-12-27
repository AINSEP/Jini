import { createApprovalHandler, type AgentToolDefinition, type AgentToolSideEffect,
  type ApprovalAnswer, type ToolExecutionContext, type ToolExecutionOptions, type ToolHandler } from '@jini-ai/core';
import { buildDomainRegistrations, indexCatalogById, refuseUnexpectedKeys, requireInputRecord } from '@jini-ai/core/registration-kit';
import type { MemorySettingsPatch, MemorySettingsStore } from './settings.js';
import { ordinarySetting, validateSettings } from './settings.js';
import type { MemorySqliteDb } from './sqlite.js';
import { invalid } from './validation.js';

export interface MemoryApprovalCard {
  readonly title: string;
  readonly toolId: string;
  readonly changes?: MemorySettingsPatch;
}

/** The host binds the authenticated owner's existing confirmation-card transport. */
export type MemoryOwnerApproval = (
  request: { ctx: ToolExecutionContext; card: MemoryApprovalCard },
  options: ToolExecutionOptions,
) => Promise<ApprovalAnswer>;

const AUTH = { permission: 'use' };
const WRITE = 'mutates-durable-state';
const EMPTY = { type: 'object', properties: {}, additionalProperties: false };
const PATCH = { type: 'object', properties: { changes: { type: 'object' } }, required: ['changes'], additionalProperties: false };

const catalog = [
  {
    name: 'memory_settings', purpose: 'Read memory settings and current retention limits.',
    metadata: {
      title: 'Read memory settings',
      search: {
        keywords: 'read settings check current retention limits recall sharing cleanup preferences',
        queries: [
          'Show the current retention limits in memory settings.',
          'Check whether automatic recall is enabled in memory.',
          'What are the current cleanup and sharing settings for saved memory?',
        ],
      },
    },
    description: `Read the app's memory settings.
Use when: Checking whether recall, cleanup or sharing is active, or before asking to change a setting.
Don't use when: Looking for a saved fact or procedure. Use notes_search.
Arguments: No arguments.
Returns: Recall preferences, retention limits and sharing switches.
Side effects: Reads settings.
Fails when: Memory is unavailable.`,
    sideEffects: 'none', authorization: AUTH, inputSchema: EMPTY,
  },
  {
    name: 'memory_update_preferences', purpose: 'Change ordinary memory recall preferences.',
    metadata: {
      title: 'Change memory recall preferences',
      search: {
        keywords: 'recall preferences enable disable profile bytes items change block limits',
        queries: [
          'Turn off automatic memory recall for future messages.',
          'Increase the number of recall items included with each message.',
          'Change the memory profile block size preference to two kilobytes.',
        ],
      },
    },
    description: `Change memory recall preferences.
Use when: The user asks to enable recall or change the size of the recall or profile block.
Don't use when: Changing cleanup, deletion limits or sharing. Use memory_update_protection.
Arguments: changes may include recallEnabled, recallItems, recallBytes or profileBytes. Example: { "changes": { "recallEnabled": false } }.
Returns: Updated settings.
Side effects: Changes recall preferences for future messages.
Fails when: A setting or value is invalid.`,
    sideEffects: WRITE, authorization: AUTH, inputSchema: PATCH,
  },
  {
    name: 'memory_update_protection', purpose: 'Ask the owner to approve retention, pruning or sharing changes.',
    metadata: {
      title: 'Request a protected memory setting change',
      search: {
        keywords: 'retention pruning sharing protected settings owner approval deletion limits storage',
        queries: [
          'Ask me to approve a change to the memory trash retention days.',
          'Request owner approval to raise the memory pruning limit.',
          'Change external sharing of saved procedures after owner approval.',
        ],
      },
    },
    description: `Change memory deletion limits or external sharing with the owner's approval.
Use when: The user asks to adjust retention, pruning, row caps, stored-content caps, or sharing of general procedures or lessons.
Don't use when: Changing ordinary recall preferences. Use memory_update_preferences.
Arguments: changes contains only protected settings. Read memory_settings to discover names. Example: { "changes": { "trashRetentionDays": 45 } }.
Returns: Updated settings after approval, or a cancellation result.
Side effects: Approved changes affect future cleanup or sharing. It presents an owner approval card.
Fails when: Values are invalid, settings changed while awaiting approval, or an owner approval path is unavailable.`,
    sideEffects: WRITE, authorization: AUTH, actorClassRule: 'confirmer-must-equal-own-delegatedBy', inputSchema: PATCH,
  },
  {
    name: 'memory_purge_data', purpose: 'Ask the owner to delete saved plugin memory.',
    metadata: {
      title: 'Request permanent deletion of saved memory',
      search: {
        keywords: 'purge erase wipe clear permanently delete all memory owner approval',
        queries: [
          'Permanently erase all saved plugin memory after I approve.',
          'Ask me to confirm a full purge of every saved memory record.',
          'Wipe all saved memory data and preferences while keeping host chat transcripts.',
        ],
      },
    },
    description: `Permanently clear saved memory after explicit owner approval.
Use when: The owner explicitly requests deletion of all plugin memory in this app.
Don't use when: The user wants to disable memory or trash one record. Disable the plugin or use notes_delete.
Arguments: No arguments.
Returns: Whether the approved deletion completed.
Side effects: Permanently clears saved records, summaries, profiles, lessons and preferences. Host chat transcripts are kept.
Fails when: An owner approval path is unavailable or the action is cancelled.`,
    sideEffects: 'deletes-durable-state', authorization: AUTH, actorClassRule: 'confirmer-must-equal-own-delegatedBy', inputSchema: EMPTY,
  },
] satisfies AgentToolDefinition[];

function changesOf(input: unknown, protectedSettings: boolean): MemorySettingsPatch {
  const value = requireInputRecord({ input });
  refuseUnexpectedKeys({ input: value, allowed: ['changes'] });
  const patch = validateSettings(value.changes);
  const keys = Object.keys(patch);
  if (!keys.length) invalid('Supply at least one memory setting to change.');
  if (keys.some(key => ordinarySetting(key) === protectedSettings)) {
    invalid(protectedSettings ? 'Use memory_update_preferences for ordinary settings.' :
      'Retention, pruning and external sharing require memory_update_protection.');
  }
  return patch;
}

function verifyOwner(ctx: ToolExecutionContext, ownerId: string | undefined): void {
  if (ownerId === undefined || ctx.principal.id !== ownerId) invalid('This memory change needs the app owner.');
}

function approved<T>({ ownerId, askOwner, prepare, describe, run }: {
  ownerId?: string | undefined; askOwner?: MemoryOwnerApproval | undefined;
  prepare: (ctx: ToolExecutionContext) => T;
  describe: (prepared: T) => MemoryApprovalCard;
  run: (prepared: T) => unknown;
}): ToolHandler {
  return createApprovalHandler<T, MemoryApprovalCard>({
    prepare: async ({ ctx }) => {
      verifyOwner(ctx, ownerId);
      return prepare(ctx);
    },
    describe: ({ prepared }) => ({ ask: true, description: describe(prepared) }),
    askHuman: async ({ ctx, description }, options) => {
      if (!askOwner) return { confirmed: false, reason: 'abandoned' };
      const answer = await askOwner({ ctx, card: description }, options);
      return answer.confirmed && answer.respondedBy !== 'human' ? { confirmed: false, reason: 'declined' } : answer;
    },
    run: async ({ prepared }) => run(prepared),
    notConfirmed: ({ reason }) => ({ changed: false, reason }),
  });
}

function verifySharing(patch: MemorySettingsPatch, configured: boolean | undefined): void {
  if ((patch.shareLessons || patch.shareProcedures) && !configured) invalid('External sharing requires a host outlet.');
}

export interface MemorySettingsTools {
  readonly settings: MemorySettingsStore;
  readonly db: MemorySqliteDb;
  readonly ownerId?: string | undefined;
  readonly askOwner?: MemoryOwnerApproval | undefined;
  readonly hasOutlet?: boolean | undefined;
}

function purge(db: MemorySqliteDb) {
  db.transaction(() => {
    db.exec(`DELETE FROM mem_records; DELETE FROM mem_field_members; DELETE FROM mem_field_values;
      DELETE FROM mem_field_definitions; DELETE FROM mem_profiles; DELETE FROM mem_tool_lessons; DELETE FROM mem_settings;`);
  }).immediate();
  return { changed: true };
}

export function buildMemorySettingsRegistrations({ settings, db, ownerId, askOwner, hasOutlet }: MemorySettingsTools) {
  const handlers: Record<string, ToolHandler> = {
    memory_settings: async ({ input }) => {
      refuseUnexpectedKeys({ input: requireInputRecord({ input }), allowed: [] });
      return settings.get();
    },
    memory_update_preferences: async ({ input }) => settings.update(changesOf(input, false)),
    memory_update_protection: approved({
      ownerId, askOwner,
      prepare(ctx) {
        const patch = changesOf(ctx.input, true);
        verifySharing(patch, hasOutlet);
        return { patch, revision: JSON.stringify(settings.get()) };
      },
      describe: ({ patch }) => ({ toolId: 'memory_update_protection', title: 'Change protected memory settings', changes: patch }),
      run: ({ patch, revision }) => settings.update(patch, revision),
    }),
    memory_purge_data: approved({
      ownerId, askOwner,
      prepare(ctx) { refuseUnexpectedKeys({ input: requireInputRecord({ input: ctx.input }), allowed: [] }); },
      describe: () => ({ toolId: 'memory_purge_data', title: 'Permanently clear saved memory' }),
      run: () => purge(db),
    }),
  };
  const derivedRisk = new Map<string, AgentToolSideEffect>([
    ['memory_settings', 'none'], ['memory_update_preferences', WRITE], ['memory_update_protection', WRITE],
    ['memory_purge_data', 'deletes-durable-state'],
  ]);
  return buildDomainRegistrations({
    domain: 'memory settings', catalogModule: 'memory settings tools', catalog: indexCatalogById({ catalog }), handlers, derivedRisk,
  });
}
