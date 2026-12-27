import { ToolInputError, type ToolRegistration } from '@jini-ai/core';

type Synchronous = 'full' | 'normal';

/** App-scoped SQLite durability preference shared by host UI and agent tools. */
export interface SqliteDurabilitySettings {
  get(): { synchronous: Synchronous };
  set(input: { synchronous: Synchronous }): Promise<{ synchronous: Synchronous }>;
}

function synchronousInput(input: unknown): Synchronous {
  // Reject extra keys so a tool caller cannot supply another app or user as the target.
  if (!input || typeof input !== 'object' || Object.keys(input).length !== 1 ||
      !('synchronous' in input) || (input.synchronous !== 'full' && input.synchronous !== 'normal')) {
    throw new ToolInputError({ message: 'SQLITE_DURABILITY_INVALID_INPUT: Pass { synchronous: "full" | "normal" }.' });
  }
  return input.synchronous;
}

/** Register the SQLite durability read/write tools with the app's existing tool catalog. */
export function createSqliteDurabilityRegistrations(settings: SqliteDurabilitySettings): readonly ToolRegistration[] {
  return [{
    descriptor: {
      id: 'get_sqlite_durability',
      purpose: 'Read how safely this app saves to its local database.',
      description: `Read the database durability setting for this app.
Use when: The user asks whether recent chat or run history can be lost in a power cut or crash, or how the database saves.
Don't use when: The user asks about backups or restoring data.
Arguments: Pass an empty object or omit the input.
Returns: { synchronous }, "full" (every save is flushed) or "normal" (faster, the last saves can be lost).
Side effects: None.
Fails when: The input contains arguments or the app setting cannot be read.`,
      keywords: 'database durability, sqlite synchronous, power loss, crash safety, save speed',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      readOnly: true, sideEffects: 'none', requiresConfirmation: false,
    },
    policy: { authorize: () => 'allow' },
    handler: async ({ input }) => {
      // This app preference does not accept caller-supplied scope selectors.
      if (input !== undefined && (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).length)) {
        throw new ToolInputError({ message: 'SQLITE_DURABILITY_INVALID_INPUT: Pass an empty object.' });
      }
      return settings.get();
    },
  }, {
    descriptor: {
      id: 'set_sqlite_durability',
      purpose: 'Choose whether this app saves its database safely or faster.',
      description: `Change the database durability setting for this app.
Use when: The user asks for safer saving after a power cut or crash, or for faster saving on a slow disk.
Don't use when: The user wants a backup or only wants to check the current setting.
Arguments: Pass { synchronous }, "full" to flush every save or "normal" to flush less often.
Returns: { synchronous }, the stored setting.
Side effects: Persists the app preference and applies it to the open database connections at once.
Fails when: synchronous is missing or is not "full" or "normal", or the database refuses the change.`,
      keywords: 'database durability, sqlite synchronous, power loss, crash safety, save speed',
      inputSchema: {
        type: 'object', properties: { synchronous: { type: 'string', enum: ['full', 'normal'] } },
        required: ['synchronous'], additionalProperties: false,
      },
      readOnly: false, sideEffects: 'mutates-durable-state', requiresConfirmation: false,
    },
    policy: { authorize: () => 'allow' },
    handler: async ({ input }) => settings.set({ synchronous: synchronousInput(input) }),
  }];
}
