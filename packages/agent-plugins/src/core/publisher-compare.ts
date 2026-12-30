import type { InstalledAgentPlugin } from '@jini-ai/core/contracts/site/agent-plugins-lifecycle';
import type { PluginPublisherChange } from '@jini-ai/core/contracts/site/host-node';

/** @file Who published an Agent Plugin revision, and whether a replacement changes that. Pure. */

const MAX_PUBLISHER_LENGTH = 160;

export type Publishable = Pick<InstalledAgentPlugin, 'id' | 'author'>;

export function publisherName(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const name = value.trim();
  return name.length > 0 && name.length <= MAX_PUBLISHER_LENGTH ? name : undefined;
}

/** The publisher segment of a declared id. A legacy `unknown/` id names nobody. */
export function declaredPublisher({ id }: Publishable): string | undefined {
  return id === undefined || id.startsWith('unknown/') ? undefined : publisherName(id.split('/')[0]);
}

export function authorName({ author }: Publishable): string | undefined {
  return publisherName(typeof author === 'string' ? author : author?.name);
}

/** Compares like with like: publisher ids when both declare one, otherwise manifest authors. A
 * revision that names nobody gives nothing to compare. @complexity O(1). */
export function compareAgentPluginPublishers(
  { previous, next }: { readonly previous: Publishable; readonly next: Publishable },
  _optional: Record<string, never> = {},
): PluginPublisherChange | undefined {
  const declared = declaredPublisher(previous) !== undefined && declaredPublisher(next) !== undefined;
  const read = declared ? declaredPublisher : authorName;
  const previousPublisher = read(previous);
  const newPublisher = read(next);
  if (!previousPublisher || !newPublisher || previousPublisher === newPublisher) return undefined;
  return { previousPublisher, newPublisher };
}

/** The first notice any of `previous` gives against `next`. @complexity O(n) revisions. */
export function findAgentPluginPublisherChange(
  { previous, next }: { readonly previous: readonly Publishable[]; readonly next: Publishable },
  _optional: Record<string, never> = {},
): PluginPublisherChange | undefined {
  for (const revision of previous) {
    const change = compareAgentPluginPublishers({ previous: revision, next });
    if (change) return change;
  }
  return undefined;
}

