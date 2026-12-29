import type { EmbeddedAgent, EmbeddedAgentOptions } from './contracts.js';
import { createEmbeddedAgent as createOpenCodeAgent } from './opencode.js';

export type * from './contracts.js';

/** The root installs and loads only the default engine. Use the Pi subpath for its opt-in peers. */
export function createEmbeddedAgent(options: EmbeddedAgentOptions): EmbeddedAgent {
  if (options.engine === 'pi') throw new Error('Import @jini-ai/embedded-agent/pi to select Pi.');
  return createOpenCodeAgent(options);
}
