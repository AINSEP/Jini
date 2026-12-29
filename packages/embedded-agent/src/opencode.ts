import type { EmbeddedAgent, EmbeddedAgentOptions } from './contracts.js';

export type * from './contracts.js';

/** Reserved engine entry until the official SDK can meet the embedded credential contract. */
export function createEmbeddedAgent(_options: EmbeddedAgentOptions): EmbeddedAgent {
  throw new Error('Embedded OpenCode is unavailable. Its SDK requires a separate server and provides no in-memory provider credential transport.');
}
