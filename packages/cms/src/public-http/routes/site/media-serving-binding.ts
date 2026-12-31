import type { VersionedMediaRepoPort } from "../../../media/versioned-repo.js";
import { createPublicMediaHandlers } from "./media-rendition.js";
import { createRenditionAccess } from "../../../media/site/rendition-access.js";
import { findMediaByIdOrSlug } from "../../../media/media-service.js";
import { resolveMediaRendition, type ResolveMediaRenditionDeps } from "../../../media/rendition-service.js";
import { sanitizeOriginalBytes } from "../../../media/original-response.js";
import type { MediaAccessEvidence } from "../../../media/site/access-evidence.js";

type AccessPorts = Parameters<typeof createRenditionAccess>[0];
type WidgetRows = NonNullable<AccessPorts['readWidgetRows']>;
/** A fresh host reader and its write-owner identity; query shapes belong to the host. */
type ReadWidgets = (required: Record<string, never>) => { repository: object; read: WidgetRows } | undefined;
export type PublicMediaBindingDeps = Omit<ResolveMediaRenditionDeps, 'createHash' | 'blobRepo' | 'renditionRepo' | 'transformRepo'> & {
  mediaRepo: ResolveMediaRenditionDeps["mediaRepo"] & Pick<VersionedMediaRepoPort, "listRetiredSlugs">;
  workspaceId: string;
  assetBlobRepo: ResolveMediaRenditionDeps['blobRepo'];
  assetRenditionRepo: ResolveMediaRenditionDeps['renditionRepo'];
  transformDefinitionRepo: ResolveMediaRenditionDeps['transformRepo'];
  postRepo: { list: AccessPorts['readEntries'] };
  videoCopy?: Parameters<typeof createPublicMediaHandlers>[0]['deps']['videoCopy'];
  mediaAccessEvidence: MediaAccessEvidence;
};

/**
 * @file Public, unauthenticated media rendition serving route (ADR-027 §4
 * frozen URL contract): `GET /m/{assetId}/{transformName}.v{version}/{slug}.{ext}`.
 *
 * Single-workspace v1 (same disclosed assumption as
 * `routes/site/analytics-ingest.ts`'s `resolveWorkspaceForHost` stub): the
 * frozen URL shape has no workspace segment at all, so this route always
 * resolves against `deps.workspaceId`.
 *
 * `slug`/`ext` (the final path segment) are read only to satisfy Express's
 * routing shape — per ADR-027 §4 they are cosmetic and never participate in
 * the lookup (`resolveMediaRendition` never sees them).
 *
 * This file also owns a second, separate public route (2026-08-24, video/embed capability):
 * `GET /m/{assetId}/original` — see {@link registerMediaOriginalVideoRoute}'s own doc for why
 * video needs a route that bypasses the transform pipeline above entirely, rather than a new
 * `TransformFormat`. Two path segments after `/m/`, never three, so it can never collide with the
 * `{transformName}.v{version}/{slug}.{ext}` shape above regardless of registration order.
 */

export function createPublicMediaRouteBinding<TContext, TAccess extends { visibility: string }, TRequest, TResponse>(required: {
  deps: PublicMediaBindingDeps;
  readWidgets: ReadWidgets;
  createHash: ResolveMediaRenditionDeps['createHash'];
  parseRangeHeader: Parameters<typeof createPublicMediaHandlers>[0]['deps']['parseRangeHeader'];
  errors: Pick<Parameters<typeof createPublicMediaHandlers>[0]['deps'], 'ImageSourceCorruptError' | 'ImageTransformUnavailableError'>;
} & Omit<Parameters<typeof createPublicMediaHandlers<TContext, TAccess, TRequest, TResponse>>[0], 'deps' | 'accessDeps' | 'createRenditionAccess'>,
_optional: Record<string, never> = {}) {
  return createPublicMediaHandlers({ ...required,
    deps: {
      get workspaceId() { return required.deps.workspaceId; },
      rendition: renditionDependencies(required), original: required.deps,
      get blobStore() { return required.deps.blobStore; },
      videoCopy: required.deps.videoCopy,
      resolveMediaRendition, sanitizeOriginalBytes, parseRangeHeader: required.parseRangeHeader, ...required.errors,
      hash: ({ identity, bytes }) => {
        const hash = required.createHash('sha256').update(identity);
        return (bytes === undefined ? hash : hash.update(bytes)).digest('hex');
      },
    },
    accessDeps: accessDependencies({ deps: required.deps, readWidgets: required.readWidgets, resolveAccess: required.resolvePostMemberAccess }),
    createRenditionAccess,
  });
}

/** Resolve the host's repository names lazily: tests and live hosts can replace adapters after
 * registration; access evidence must use the current post/widget repository identities. */
function renditionDependencies({ deps, createHash }: { deps: PublicMediaBindingDeps; createHash: ResolveMediaRenditionDeps['createHash'] }, _optional = {}): ResolveMediaRenditionDeps {
  return {
    get mediaRepo() { return deps.mediaRepo; }, get blobRepo() { return deps.assetBlobRepo; },
    get renditionRepo() { return deps.assetRenditionRepo; }, get transformRepo() { return deps.transformDefinitionRepo; },
    get blobStore() { return deps.blobStore; }, get imageTransformer() { return deps.imageTransformer; },
    get clock() { return deps.clock; }, get idGen() { return deps.idGen; }, createHash,
  };
}

function accessDependencies({ deps, readWidgets, resolveAccess }: {
  deps: PublicMediaBindingDeps; readWidgets: ReadWidgets; resolveAccess: (input: { raw: string | null | undefined }) => { visibility: string };
}, _optional = {}): AccessPorts {
  return {
    get workspaceId() { return deps.workspaceId; },
    get cache() {
      const entryRepo = readWidgets({})?.repository;
      return deps.mediaAccessEvidence.getCache({ postRepo: deps.postRepo, ...(entryRepo === undefined ? {} : { entryRepo }) });
    },
    nowMs: () => deps.clock.nowMs(), readEntries: input => deps.postRepo.list(input),
    get readWidgetRows() { return readWidgets({})?.read; },
    findMedia: input => findMediaByIdOrSlug({ deps: { mediaRepo: deps.mediaRepo }, input }),
    readRetiredSlugs: input => deps.mediaRepo.listRetiredSlugs(input),
    isGated: ({ entry }) => resolveAccess({ raw: entry.memberAccessJson }).visibility !== 'public',
  };
}

export { publicVideoCopy } from "../../../media/public-video-copy.js";
