import type { OpencodeClient, Part } from '@opencode-ai/sdk/v2';
import type { TokenCounts } from '../../limits.js';

function reply(part: Part): TokenCounts[] {
  if (part.type !== 'step-finish') return [];
  const { input, output, reasoning, cache } = part.tokens;
  return [{ input, output: output + reasoning, cacheRead: cache.read, cacheWrite: cache.write }];
}

/** The token counts of each model reply in this turn, subagents included. */
export async function sessionReplies(client: OpencodeClient, sessionID: string, earlier: ReadonlySet<string>) {
  const options = { throwOnError: true as const };
  const { data: children } = await client.session.children({ sessionID }, options);
  const sessions = await Promise.all([sessionID, ...children.map(child => child.id)]
    .map(id => client.session.messages({ sessionID: id }, options)));
  return sessions.flatMap(({ data }) => data)
    .filter(message => !earlier.has(message.info.id))
    .flatMap(message => message.parts.flatMap(reply));
}
