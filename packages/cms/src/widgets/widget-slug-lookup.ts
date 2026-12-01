import type { UUID } from "@jini-ai/core/primitives";
import type { EntryRepoPort } from "../entries/index.js";
import { WIDGET_CONTENT_TYPE } from "./types.js";

/** One concurrent lookup per distinct slug; callers own missing-target diagnostics. */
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
