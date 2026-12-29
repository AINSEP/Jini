import type { EmbeddedAgent, EmbeddedAgentOptions } from './contracts.js';
import { createEmbeddedAgent as createOpenCodeAgent } from './opencode.js';
import { createEmbeddedAgent as createPiAgent } from './pi.js';

export type * from './contracts.js';

export function createEmbeddedAgent(options: EmbeddedAgentOptions): EmbeddedAgent {
  return options.engine === 'opencode' ? createOpenCodeAgent(options) : createPiAgent(options);
}
