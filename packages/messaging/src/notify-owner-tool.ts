import type { AgentToolDefinition } from '@jini-ai/core';

/** Catalog metadata only. The host must explicitly bind and expose any future implementation. */
export const notifyOwnerTool = {
  name: 'messaging.notify_owner',
  description: 'Send a text notification to the configured owner.',
  enabledByDefault: false,
  sideEffects: 'mutates-durable-state',
  authorization: { permission: 'messaging.notify_owner' },
  inputSchema: {
    type: 'object',
    properties: { text: { type: 'string', minLength: 1 } },
    required: ['text'],
    additionalProperties: false,
  },
} as const satisfies AgentToolDefinition & { readonly enabledByDefault: false };
