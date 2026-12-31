import type { Clock, JsonObject } from "@jini-ai/core/primitives";
import type { OutboxPort } from "@jini-ai/core/contracts/events";
import type { createEntry, updateEntry, importEntry, toEntryOutbox } from "../entries/index.js";
import type { registerContentType, toContentTypeOutbox, IndexProvisionerPort } from "../content-types/index.js";
import type { findMediaByIdOrSlug, getLatestTransformDefinition } from "../media/index.js";
import type { resolveMediaCaptionsTrack } from "../media/site/public-path.js";
import type { PublicPostRecord } from "../posts/post.js";
import type { EntryRefRow } from "./ports.js";
import type { BeforeSaveHookPort as PostBeforeSaveHookPort } from "../posts/post-before-save.js";
import type { MediaContentTypeStorePort as MediaContentTypeStore } from "../media/site/content-type-store.js";
import type { ForgetRemovedEntity } from "../trash/ports.js";

/** Host-owned post snapshot: only the fields the widgets services read or forward. */
export type PostRecord = Pick<PublicPostRecord,
  | "id" | "workspaceId" | "title" | "slug" | "bodyJson" | "status" | "kind" | "bodyFormat"
  | "updatedAt" | "version" | "deletedAt" | "publishedAt" | "publishAt" | "templateChoice" | "overridesThemePage" | "ext"
>;

/** Host-owned blob content-type lookup; absent sha256 keys mean the blob has not been sniffed yet.
 * Widgets only consumes batch reads; the host retains storage and write ownership. */
export type MediaContentTypeStorePort = Pick<MediaContentTypeStore, "getMany">;

/** Reads stay host-owned; post writes below receive this same bound repository. */
export interface PostRepoPort {
  findById(required: { workspaceId: string; id: string }): Promise<PostRecord | null>;
  findBySlug(required: { workspaceId: string; slug: string }): Promise<PostRecord | null>;
}

export type ForgetRemovedPostFn = ForgetRemovedEntity;
export type BeforeSaveHookPort = PostBeforeSaveHookPort;

type PostWriteDeps = { repo: PostRepoPort; clock: Clock; outbox: OutboxPort; beforeSaveHook?: BeforeSaveHookPort | undefined };
type PostAttribution = { actorId?: string; delegatedByWorkspaceId?: string | null | undefined; delegatedById?: string | null | undefined };

/** Required host behavior. No sibling-domain value enters the widgets runtime closure. */
export interface WidgetHostPorts {
  entries: {
    createEntry: typeof createEntry;
    updateEntry: typeof updateEntry;
    importEntry: typeof importEntry;
    toEntryOutbox: typeof toEntryOutbox;
    isVersionConflict(error: unknown): boolean;
  };
  contentTypes: {
    registerContentType: typeof registerContentType;
    toContentTypeOutbox: typeof toContentTypeOutbox;
    createIndexProvisioner(): IndexProvisionerPort;
    alreadyExists(error: unknown): { tombstoned: boolean } | null;
  };
  posts: {
    isTrashed(post: PostRecord): boolean;
    isVersionConflict(error: unknown): error is Error & { currentVersion: number };
    isNotFound(error: unknown): boolean;
    updatePost(required: {
      deps: PostWriteDeps;
      input: PostAttribution & {
        workspaceId: string; id: string; title: string; slug: string;
        status: PostRecord["status"]; bodyJson: JsonObject; expectedVersion: number;
      };
    }, optional?: Record<string, never>): Promise<{ post: PostRecord }>;
    restorePostForward(required: {
      deps: PostWriteDeps & { forgetRemoved: ForgetRemovedPostFn };
      input: PostAttribution & { prior: PostRecord };
    }, optional?: Record<string, never>): Promise<unknown>;
    findPublishedPostById(required: { deps: { repo: PostRepoPort }; input: { workspaceId: string; id: string } }, optional?: Record<string, never>): Promise<PostRecord | null>;
    findPublishedPostBySlug(required: { deps: { repo: PostRepoPort }; input: { workspaceId: string; slug: string } }, optional?: Record<string, never>): Promise<PostRecord | null>;
  };
  media: {
    findMediaByIdOrSlug: typeof findMediaByIdOrSlug;
    getLatestTransformDefinition: typeof getLatestTransformDefinition;
    publicTransformName: string;
    /** G7-9: resolves a video/audio asset's `captions` reference to its public WebVTT track. Optional
     *  so a host that never binds it keeps rendering players exactly as before (no `<track>`). */
    resolveMediaCaptionsTrack?: typeof resolveMediaCaptionsTrack;
  };
  entryRefs: {
    extract(required: {
      workspaceId: string; sourceEntryId: string; sourceEntryType: string;
      bodyJson: unknown; fieldsExt: Record<string, unknown>;
    }, optional?: Record<string, never>): readonly EntryRefRow[];
  };
  slugify(text: string): string;
}
