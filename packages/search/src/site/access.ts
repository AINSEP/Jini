/**
 * @file The fail-closed last check before a search hit is shown (`@jini-ai/search`'s
 * `SearchAccessPort`) for the CMS's posts and pages. A provider's index may lag the database; this
 * re-reads the rows the hits name, in one query per collection, and keeps only the keys that are
 * live right now and, when member-gated, open to one of the viewer's audiences.
 *
 * Fails closed: a key of another site or workspace, of an unknown collection, of a missing,
 * draft, trashed or still-scheduled row, or with an unreadable gate is never visible. An agent
 * publication held by a workspace pause is filtered here so release needs no index rewrite.
 */
import { toIsoDateTime } from '@jini-ai/core/primitives';
import type { Kysely } from "kysely";
import type { StorageKernel } from "@jini-ai/core/contracts/storage";
import { encodeSearchKey } from "../contract.js";
import type { SearchDocumentKey } from '@jini-ai/core/contracts/site/search';
import type { SearchAccessPort } from "../ports.js";
/** The member-context fields search reads; the host's member context satisfies it structurally. */
type SearchMemberContext = { readonly isAuthenticated: boolean; readonly activeTierIds: readonly string[]; readonly isPaid: boolean };
import {
  CMS_SEARCH_COLLECTIONS, MEMBER_AUDIENCE, cmsSearchVisibility, isRowLive,
  type CmsSearchDatabase, type CmsSearchPostRow, type CmsSearchResolveMemberAccess, type CmsSearchRules,
} from "./cms-document-source.js";

/**
 * A viewer's search audiences, from their validated member context (never from request input):
 * none for an anonymous viewer, otherwise `members`, `paid` when entitled, and one token per tier.
 * Uses the same tokens `cmsSearchVisibility` writes, so the two cannot drift apart.
 * @complexity O(a) in the active tier count.
 */
export function memberSearchAudiences(required: { context: SearchMemberContext }, _optional: Record<string, never> = {}): string[] {
  const { context } = required;
  if (!context.isAuthenticated) return [];
  return [MEMBER_AUDIENCE.members, ...(context.isPaid ? [MEMBER_AUDIENCE.paid] : []), ...context.activeTierIds.map((tierId) => MEMBER_AUDIENCE.tier({ tierId }))];
}

/** Whether a gated row is open to any of `audiences`. @complexity O(r·a), both small. */
function audienceAllows(
  { memberAccessJson, audiences, resolveMemberAccess }: { memberAccessJson: string | null; audiences: readonly string[]; resolveMemberAccess: CmsSearchResolveMemberAccess },
  _optional = {},
): boolean {
  const visibility = cmsSearchVisibility({ memberAccessJson, resolveMemberAccess });
  return visibility.kind === "public" || visibility.audiences.some(audience => audiences.includes(audience));
}

/** Keys grouped by known collection; keys of other sites and unknown collections are dropped here.
 *  @complexity O(k). */
function groupKeys({ siteId, keys, collections }: { siteId: string; keys: readonly SearchDocumentKey[]; collections: readonly string[] }, _optional = {}): Map<string, SearchDocumentKey[]> {
  const groups = new Map<string, SearchDocumentKey[]>();
  for (const key of keys) {
    const collection = key.collection;
    if (key.siteId !== siteId || !collections.includes(collection)) continue;
    groups.set(collection, [...(groups.get(collection) ?? []), key]);
  }
  return groups;
}

/** Host-supplied workspace hold reader, structurally compatible with the CMS reader. */
interface AgentHoldReader {
  heldSince(required: { workspaceId: string }): Promise<string | null>;
}

type AccessPosts = CmsSearchDatabase['posts'] & { created_by_kind: string };
type AccessDatabase = { posts: AccessPosts };
type AccessKernel = StorageKernel<Kysely<AccessDatabase>, AccessDatabase>;
type AccessRow = Pick<CmsSearchPostRow, 'id' | 'workspace_id' | 'status' | 'publish_at' | 'deleted_at' | 'member_access_json'> & { created_by_kind?: string };

const UNREADABLE_HOLD = Symbol('unreadable-hold');
type ActiveHold = string | typeof UNREADABLE_HOLD;

async function readAgentHold({ agentHold, workspaceId }: { agentHold: AgentHoldReader; workspaceId: string }): Promise<ActiveHold | null> {
  try { return await agentHold.heldSince({ workspaceId }); }
  catch { return UNREADABLE_HOLD; }
}

async function readWorkspaceHolds({ groups, agentHold }: { groups: ReadonlyMap<string, readonly SearchDocumentKey[]>; agentHold: AgentHoldReader | undefined }): Promise<ReadonlyMap<string, ActiveHold>> {
  const holds = new Map<string, ActiveHold>();
  if (!agentHold) return holds;
  const workspaceIds = new Set([...groups.values()].flatMap(keys => keys.map(key => key.workspaceId)));
  await Promise.all([...workspaceIds].map(async workspaceId => {
    const hold = await readAgentHold({ agentHold, workspaceId });
    if (hold !== null) holds.set(workspaceId, hold);
  }));
  return holds;
}

function heldAgentSchedule({ row, hold }: { row: AccessRow; hold: ActiveHold | undefined }): boolean {
  if (hold === undefined || row.created_by_kind !== 'agent' || row.publish_at === null) return false;
  return hold === UNREADABLE_HOLD || row.publish_at > hold;
}

async function readAccessRows({ kernel, collection, keys, includeCreator }: { kernel: AccessKernel; collection: string; keys: readonly SearchDocumentKey[]; includeCreator: boolean }): Promise<AccessRow[]> {
  if (keys.length === 0) return [];
  return kernel.run(db => {
    const query = db.selectFrom("posts")
      .select(["id", "workspace_id", "status", "publish_at", "deleted_at", "member_access_json"])
      .where("kind", "=", collection).where("id", "in", keys.map(key => key.documentId));
    return includeCreator ? query.select("created_by_kind").execute() : query.execute();
  });
}

async function readCollectionRows({ kernel, collection, keys, holds }: { kernel: AccessKernel; collection: string; keys: readonly SearchDocumentKey[]; holds: ReadonlyMap<string, ActiveHold> }): Promise<AccessRow[]> {
  const held: SearchDocumentKey[] = [];
  const ordinary: SearchDocumentKey[] = [];
  for (const key of keys) {
    (holds.has(key.workspaceId) ? held : ordinary).push(key);
  }
  // Older hosts do not need the origin column when the optional policy is inactive.
  const rows = await readAccessRows({ kernel, collection, keys: ordinary, includeCreator: false });
  return rows.concat(await readAccessRows({ kernel, collection, keys: held, includeCreator: true }));
}

/**
 * The access port over one site's content database. Generic over the host's schema `DB`: the host
 * kernel is borrowed through the `posts` slice search reads.
 * @example createCmsSearchAccessPort({ kernel, now, isLiveAt, resolveMemberAccess }).visibleKeys({ siteId, keys, audiences })
 * @param optional.agentHold - Reads the site's workspace pause to recheck agent schedules at query time.
 * @complexity visibleKeys: one indexed query per collection present among the keys, O(k) work. A
 * configured hold adds one read per workspace and at most one more query per collection.
 */
export function createCmsSearchAccessPort<DB>(
  required: { readonly kernel: StorageKernel<Kysely<DB>, DB>; readonly now: () => number } & CmsSearchRules,
  optional: { readonly collections?: readonly string[]; readonly agentHold?: AgentHoldReader } = {},
): SearchAccessPort {
  const { now, isLiveAt, resolveMemberAccess } = required;
  const kernel = required.kernel as unknown as AccessKernel;
  const collections = optional.collections ?? CMS_SEARCH_COLLECTIONS;
  return {
    async visibleKeys({ siteId, keys, audiences }) {
      const nowIso = toIsoDateTime({ epochMs: now() });
      const visible = new Set<string>();
      const groups = groupKeys({ siteId, keys, collections });
      const holds = await readWorkspaceHolds({ groups, agentHold: optional.agentHold });
      for (const [collection, group] of groups) {
        const rows = await readCollectionRows({ kernel, collection, keys: group, holds });
        const byId = new Map(rows.map(row => [row.id, row]));
        for (const key of group) {
          const row = byId.get(key.documentId);
          // The workspace is part of the key: a hit can never borrow another workspace's row.
          if (row?.workspace_id !== key.workspaceId || !isRowLive({ row, nowIso, isLiveAt })
            || heldAgentSchedule({ row, hold: holds.get(key.workspaceId) })
            || !audienceAllows({ memberAccessJson: row.member_access_json, audiences, resolveMemberAccess })) continue;
          visible.add(encodeSearchKey({ key }));
        }
      }
      return visible;
    },
  };
}
