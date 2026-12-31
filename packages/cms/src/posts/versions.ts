import { isTrashed } from "@jini-ai/core/contracts/site/soft-delete";
import { isPublicPost, PostNotFoundError, PostValidationError, type PostRepoPort, type PostRevisionRecord } from "./post.js";

type Scope = { workspaceId: string; postId: string };
type Summary = Omit<PostRevisionRecord, "stateJson">;
export interface VersionReads {
  versionPage?(input: Scope & { before?: number; limit: number }): Promise<Summary[]>;
  versionById?(input: Scope & { revisionId: string }): Promise<PostRevisionRecord | undefined>;
}

export function summary({ stateJson: _snapshot, ...fields }: PostRevisionRecord): Summary {
  return fields;
}

async function live(repo: PostRepoPort, scope: Scope) {
  const row = await repo.findById({ workspaceId: scope.workspaceId, id: scope.postId });
  if (!isPublicPost(row) || isTrashed(row)) throw new PostNotFoundError("Content was not found");
  return row;
}

function positive(value: number) {
  if (!Number.isSafeInteger(value) || value < 1) throw new PostValidationError("Expected a positive version or page size");
  return value;
}

export async function listPostVersions({ repo, workspaceId, postId, before, limit = 25 }: Scope & {
  repo: PostRepoPort; before?: number | undefined; limit?: number | undefined;
}) {
  const scope = { workspaceId, postId };
  const current = await live(repo, scope);
  const size = Math.min(100, positive(limit));
  const page = { ...scope, limit: size + 1, ...(before === undefined ? {} : { before: positive(before) }) };
  const rows = repo.versionPage ? await repo.versionPage(page)
    : (await repo.listRevisions(scope)).filter(row => before === undefined || row.seq < before).reverse().map(summary);
  const items = rows.slice(0, size);
  return { currentVersion: current.version, items, nextBefore: rows.length > size ? items.at(-1)!.seq : null };
}

export async function readPostVersion({ repo, ...scope }: Scope & { repo: PostRepoPort; revisionId: string }) {
  const current = await live(repo, scope);
  const revision = repo.versionById ? await repo.versionById(scope)
    : (await repo.listRevisions(scope)).find(row => row.id === scope.revisionId);
  if (!revision || revision.stateJson.id !== current.id || revision.stateJson.workspaceId !== current.workspaceId ||
      revision.stateJson.kind !== current.kind) throw new PostNotFoundError("Revision was not found");
  return { currentVersion: current.version, revision };
}

function text(value: unknown): string {
  return typeof value === "string" ? value : JSON.stringify(value, null, 2) ?? "";
}

/** Field-level pairs for the file diff renderer, including added and removed extension data. */
export function comparePostVersions({ left, right }: { left: PostRevisionRecord; right: PostRevisionRecord }) {
  if (left.workspaceId !== right.workspaceId || left.postId !== right.postId) throw new PostValidationError("Versions must belong to one item");
  const fields = ["title", "bodyJson", "bodyHtml", "ext", "slug", "status", "publishAt", "publishedAt", "author", "featuredMediaId",
    "featured", "showAuthor", "templateChoice", "overridesThemePage", "seoExtJson", "memberAccessJson"] as const;
  return fields.flatMap(field => {
    const before = left.stateJson[field], after = right.stateJson[field];
    const original = text(before), modified = text(after);
    if (original === modified && typeof before === typeof after) return [];
    const change = before === undefined ? "added" : after === undefined ? "removed" : "changed";
    return [{ field, change, original, modified }];
  });
}
