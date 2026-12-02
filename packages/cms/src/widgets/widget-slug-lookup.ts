import type { UUID } from "@jini-ai/core/primitives";
import type { EntryRepoPort } from "../entries/index.js";
import { WIDGET_CONTENT_TYPE } from "./types.js";

/** One concurrent lookup per distinct slug; callers own missing-target diagnostics.
 * HTML callers consult only id-less refs: an authored id is authoritative over a slug. A miss
 * stays absent so rendering can warn and degrade to a placeholder instead of throwing.
 * entries_workspace_type_slug_unique (workspaceId, type, slug) makes multiple matches
 * structurally impossible; a zero-result lookup is the only ambiguity case to handle here.
 * @complexity O(s) lookups over distinct slugs, run concurrently. */
export async function lookupWidgetSlugIds(
  { entryRepo, workspaceId, slugs }: { entryRepo: Pick<EntryRepoPort, "findBySlug">; workspaceId: UUID; slugs: Iterable<string> },
  { onMissing }: { onMissing?: (slug: string) => void } = {},
): Promise<ReadonlyMap<string, UUID>> {
  const idBySlug = new Map<string, UUID>();
  await Promise.all(Array.from(new Set(slugs)).map(async (slug) => {
    const entry = await entryRepo.findBySlug({ workspaceId, type: WIDGET_CONTENT_TYPE, slug });
    if (entry) idBySlug.set(slug, entry.id);
    else onMissing?.(slug);
  }));
  return idBySlug;
}
