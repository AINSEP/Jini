import type { EmbeddedAgent, EmbeddedAgentOptions } from './contracts.js';
import { createEmbeddedAgent as createOpenCodeAgent } from './opencode.js';

export type * from './contracts.js';

export function createEmbeddedAgent(options: EmbeddedAgentOptions): EmbeddedAgent {
  if (options.engine !== 'pi') return createOpenCodeAgent(options);
  const agent = import('./pi.js').then(module => module.createEmbeddedAgent(options));
  return { async run(turn) { return (await agent).run(turn); } };
}
