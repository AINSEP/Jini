import type { MediaRecord } from "@jini-ai/core/contracts/site/cms-media";
import type { MediaToolSummary } from "@jini-ai/core/contracts/site/media-tool-ports";

/** Shared editorial fields only: callers retain their original provenance inclusion rules.
 * @complexity O(1); no lookup, mutation or private record fields escape.
 */
export function toMediaToolSummary({ record }: { record: MediaRecord }, _optional: Record<string, never> = {}): Omit<MediaToolSummary, "source"> & Pick<MediaRecord, "status"> {
  return {
    id: record.id,
    createdBy: record.createdBy ?? null,
    slug: record.slug,
    title: record.title,
    alt: record.alt,
    caption: record.caption,
    credit: record.credit,
    ...(record.description === undefined ? {} : { description: record.description }),
    sha256: record.source.sha256,
    status: record.status,
    version: record.version,
  };
}
