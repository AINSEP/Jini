
import { nowIso as clockNowIso } from "@jini-ai/core/primitives";
import { executeCommand } from "@jini-ai/cms/core";

import type { contentHash as ContentHash } from "@jini-ai/cms/publish/content/content-hash";


import type { RetireTarget } from "@jini-ai/cms/publish/content/type-registry";
import type { PackedEntity } from "@jini-ai/cms/publish/transfer";

import { restorePostForward } from "./post-trash.js";
import { retirePostForReplacement } from "./post-retire.js";
import { PostConflictError, PostNotFoundError, ROOT_SLUG, type PostRecord } from "@jini-ai/cms/posts/post";
import type { PostKind } from "@jini-ai/core/contracts/site/post-kind";
import type { packedStateOf as PackedStateOf, contributePostPublish, PublishContentDeps, PostPorts } from "./publish-content.js";

  /**
   * S4's read half (`publish-overwrite-live-plan-2026-09-24.md` §4/§5) — reports the live row a
   * slug-clash overwrite would retire, or `null` when there is none. Never writes.
   *
   * The three conditions under which there is nothing to retire, matching precheck's own
   * slug-taken branch it is meant to answer for:
   * - the slug is free, or already held by `entity` itself — nothing to overwrite;
   * - `entity.id` already exists at this destination — a same-id collision needs a different remedy
   *   (a kind change, S11) than retiring some unrelated row;
   * - the slug is {@link ROOT_SLUG} — the home page has no other address to move to
   *   ({@link retirePostForReplacement}'s own refusal, mirrored here so the box is never even offered).
   *
   * @complexity O(1) — two indexed repo reads, same as precheck.
   */
  async function planRetire({ deps, postRepo, stateOf, entity, contentHash }: {
    contentHash: typeof ContentHash;
    deps: PublishContentDeps; postRepo: PostPorts["repo"] | undefined;
    stateOf: (row: PostRecord) => ReturnType<typeof PackedStateOf>; entity: PackedEntity;
  }): Promise<RetireTarget | null> {
    if (!postRepo) return null;
    const slug = entity.state.slug;
    if (typeof slug !== "string" || slug.length === 0 || slug === ROOT_SLUG) return null;

    const holder = await postRepo.findBySlug({ workspaceId: deps.workspaceId, slug });
    if (!holder || holder.id === entity.id) return null;

    const existingHere = await postRepo.findById({ workspaceId: deps.workspaceId, id: entity.id });
    if (existingHere) return null;

    return {
      entityType: holder.kind,
      entityId: holder.id,
      entityLabel: holder.title,
      hash: contentHash({ entityType: holder.kind, state: await stateOf(holder) }),
    };
  }

  /**
   * S4's write half — retires `target` (moves it to Trash under a renamed slug, never in place)
   * through the same `executeCommand` gateway `apply()` uses, wrapping
   * {@link retirePostForReplacement} exactly the way `routes/pages/delete.ts:46-92` wraps
   * `deletePost`: `operation: "delete"`, inverse is the holder's own prior `deletedAt` — `null` for a
   * live holder, its trash time for one that was already trashed. A revert must put the row back
   * exactly where it was, not always un-trash it: `retirePostForReplacement` only renames an
   * already-trashed holder (its own doc), so a literal `{deletedAt: null}` inverse would un-trash a
   * row the human had trashed before this run ever touched it.
   *
   * `captureInverse` reads `target`'s CURRENT row and closes over it as `holder`; `execute` reuses
   * that same read as `retirePostForReplacement`'s required `expectedVersion`, rather than a second,
   * later read, because `executeCommand` guarantees `captureInverse` resolves before `execute` runs
   * (`core/commands/command.ts`'s own "Order matters: idempotency check -> inverse capture ->
   * execute -> record"). The apply loop (S5) is what re-verifies `target.hash` against a FRESH
   * `planRetire()` immediately before calling this — a holder that changed between plan and apply is
   * caught there, not here.
   *
   * `undo()` restores `holder` forward through {@link restorePostForward} — the same primitive
   * the apply rollback uses — and is also what the gateway's `mutation.rollback` calls on a
   * change-set-record failure, so every path that can need to "put this retire back" restores
   * identically.
   *
   * @complexity O(1) plus `executeCommand`'s own cost, same as `apply()`.
   */
  async function retire({ deps, entityType, postRepo: repo, stateOf, input, policy }: {
    policy: Parameters<typeof contributePostPublish>[0];
    deps: PublishContentDeps; entityType: PostKind; postRepo: PostPorts["repo"] | undefined;
    stateOf: (row: PostRecord) => ReturnType<typeof PackedStateOf>;
    input: { target: RetireTarget; principalId: string; idempotencyKey: string };
  }, _optional: Record<string, never> = {}): Promise<{ changeSetId: string; undo(): Promise<void> }> {
    const { changeSets, authorize, outbox, postRepo, forgetRemovedPost, removePost } = retirementPorts({ deps, entityType, postRepo: repo });
    const gatewayDeps = { clock: deps.clock, idGen: deps.idGen, changeSets, outbox, authorize };
    // The apply run's vouched actor (admin user or assistant agent), refused when absent — never an invented user.
    const actor = policy.applyRunActor({ deps, principalId: input.principalId });
    const { target } = input;

    let holder: PostRecord | null = null;
    let retired: PostRecord | null = null;

    const undoRetire = async () => {
      await undoRetiredPost({ holder, retired, postRepo, deps, outbox, forgetRemovedPost, input });
    };

    const { changeSetId } = await executeCommand({
      deps: gatewayDeps,
      command: {
        workspaceId: deps.workspaceId,
        actor,
        summary: `Retire ${target.entityType} '${target.entityId}' for publish overwrite`,
        permission: "content.write",
        idempotencyKey: input.idempotencyKey,
      },
      mutation: {
        entityType: target.entityType,
        entityId: target.entityId,
        operation: "delete",
        captureInverse: async () => {
          holder = await postRepo.findById({ workspaceId: deps.workspaceId, id: target.entityId });
          return captureRetiredPostInverse({ holder, target, stateOf, contentHash: policy.contentHash });
        },
        execute: async () => {
          const result = await executePostRetire({ holder, deps, postRepo, outbox, removePost, target, input });
          retired = result.post;
          return result;
        },
        captureEntityVersion: ({ result }) => result.post.version,
        rollback: undoRetire,
      },
    });

    return { changeSetId, undo: undoRetire };
  }

function retirementPorts({ deps, entityType, postRepo }: {
  deps: PublishContentDeps; entityType: PostKind; postRepo: PostPorts["repo"] | undefined;
}) {
  const { changeSets, authorize, outbox } = deps;
  const forgetRemovedPost = deps.ports.post?.forgetRemoved;
  const removePost = deps.ports.post?.remove;
  if (!changeSets || !authorize || !outbox || !postRepo || !forgetRemovedPost || !removePost) {
    throw new Error(
      `publish-content: ${entityType}.retire() requires PublishContentDeps.changeSets/authorize/` +
        "outbox and ports.post.repo/forgetRemoved/remove — wire them from the real apply-loop " +
        "composition root (features/publish-content/apply-loop.ts)."
    );
  }
  return { changeSets, authorize, outbox, postRepo, forgetRemovedPost, removePost };
}

async function undoRetiredPost({ holder, retired, postRepo, deps, outbox, forgetRemovedPost, input }: {
  holder: PostRecord | null; retired: PostRecord | null; postRepo: PostPorts["repo"]; deps: PublishContentDeps;
  outbox: NonNullable<PublishContentDeps["outbox"]>; forgetRemovedPost: NonNullable<PostPorts["forgetRemoved"]>;
  input: { principalId: string };
}, _optional: Record<string, never> = {}) {
  // The gateway captured and validated holder before execute or rollback can run.
  if (holder!.deletedAt && retired && retired.version === holder!.version) {
    await undoTrashedSlugMove({ holder: holder!, retired, postRepo });
    return;
  }
  await restorePostForward({
    deps: { repo: postRepo, clock: deps.clock, outbox, forgetRemoved: forgetRemovedPost },
    input: { prior: holder!, actorId: input.principalId },
  });
}

/** A trashed holder was only relocated, so compensation must preserve the Trash index's version.
 * Check the actual retired slug as well: a later relocation can keep that same version too.
 */
async function undoTrashedSlugMove({ holder, retired, postRepo }: {
  holder: PostRecord; retired: PostRecord; postRepo: PostPorts["repo"];
}, _optional: Record<string, never> = {}): Promise<void> {
  await postRepo.transaction({ fn: async () => {
    const current = await postRepo.findById({ workspaceId: holder.workspaceId, id: holder.id });
    if (!current || current.version !== retired.version || current.slug !== retired.slug || current.deletedAt !== retired.deletedAt) return;
    // No revision/event/index change: the original relocation made none. Preserve other fields,
    // and let a real edit that wins this compare-and-set keep its newer version intact.
    await postRepo.saveIfVersion({ record: { ...current, slug: holder.slug }, ifVersion: retired.version, ifSlug: retired.slug });
  } });
}

async function captureRetiredPostInverse({ holder, target, stateOf, contentHash }: {
  contentHash: typeof ContentHash;
  holder: PostRecord | null; target: RetireTarget; stateOf: (row: PostRecord) => ReturnType<typeof PackedStateOf>;
}) {
          if (!holder) {
            throw new PostNotFoundError(`${target.entityType} '${target.entityId}' was not found`);
          }
          // The apply loop's own re-check runs before this read, outside any lock; checking the
          // hash again here, on the row whose version `execute` pins, closes that gap.
          if (contentHash({ entityType: holder.kind, state: await stateOf(holder) }) !== target.hash) {
            throw new PostConflictError(`the live ${target.entityType} at this address changed after this run's plan was built`);
          }
          // The slug too: a retire renames it, so a revert from history must be able to move it back.
          return { deletedAt: holder.deletedAt ?? null, slug: holder.slug };
}

function executePostRetire({ holder, deps, postRepo, outbox, removePost, target, input }: {
  holder: PostRecord | null; deps: PublishContentDeps; postRepo: PostPorts["repo"];
  outbox: NonNullable<PublishContentDeps["outbox"]>; removePost: NonNullable<PostPorts["remove"]>;
  target: RetireTarget; input: { principalId: string };
}) {
          // executeCommand awaits successful captureInverse, which requires holder.
          return retirePostForReplacement({
            deps: { repo: postRepo, clock: deps.clock, outbox, remove: removePost },
            input: {
              workspaceId: deps.workspaceId,
              id: target.entityId,
              expectedVersion: holder!.version,
              today: todayStamp({ nowIso: clockNowIso({ clock: deps.clock }) }),
              actorId: input.principalId,
            },
          });
}

/** S4 (`publish-overwrite-live-plan-2026-09-24.md`): retire the live row a slug-clash overwrite replaces. */
export function postRetireMethods({ deps, kind, packedStateOf, policy }: { deps: PublishContentDeps; kind: PostKind; packedStateOf: typeof PackedStateOf; policy: Parameters<typeof contributePostPublish>[0] }, _optional = {}) {
  const entityType = kind;
  const postRepo = deps.ports.post?.repo;
  const stateOf = (row: PostRecord) => packedStateOf({ termPorts: deps.ports.term, row, readTermIds: policy.readTermIds, withTermIds: policy.withTermIds });

  return {
    planRetire: ({ entity }: { entity: PackedEntity }, _optional = {}) => planRetire({ deps, postRepo, stateOf, entity, contentHash: policy.contentHash }),
    retire: (input: Parameters<typeof retire>[0]["input"]) => retire({ deps, entityType, postRepo, stateOf, input, policy }),
  };
}

/**
 * `yyyymmdd` from an ISO clock reading — {@link retirePostForReplacement}'s own `today` input shape
 * (`post.ts`'s own doc: "supplied by the caller rather than derived from `clockNowIso({ clock: deps.clock })`'s ISO
 * format"). The one place that derivation happens, so `retire()` above stays a pure caller of it.
 */
function todayStamp({ nowIso }: { nowIso: string }, _optional: Record<string, never> = {}): string {
  return nowIso.slice(0, 10).replace(/-/g, "");
}
