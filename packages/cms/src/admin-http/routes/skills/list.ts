import { recordFailureCopy, type ErrorReporter } from "@jini-ai/core/errors/reporter";
import { ToolInputError } from "@jini-ai/core";
import { ok, routeReply, type JsonRouteSpec, type RouteReply } from "@jini-ai/core/contracts/server";
import { rejectRoute } from "@jini-ai/core/errors/route-refusal";

import type { SkillRoutePrincipal } from "./shared.js";

/**
 * @file `GET /api/admin/v1/workspaces/:workspaceId/skills` — the installed-skills listing, with its
 * own HTTP validators.
 *
 * A plain read: workspace guard, authorize, then the host's listing. The answer carries a weak ETag
 * over the exact JSON body, `Cache-Control: private, no-cache` and `Vary: Cookie`; a matching
 * `If-None-Match` answers a bare 304 with the same validators. Matching happens here, after the
 * permission check, so a cached validator can never bypass the workspace or authorization guards.
 * Unexpected discovery failures go to the host's redacted 500; only the discovery owner's input
 * error (a duplicate skill name) is answered with recovery copy and its incident reference.
 */

/** The installed skills of the served workspace, projected by the host; the route serializes them as given. */
type ManagedSkillsListFn = (required?: Record<string, never>, optional?: Record<string, never>) => Promise<readonly unknown[]>;

/** The deps this route reads. */
export interface SkillListRouteDeps {
  workspaceId: string;
  listManagedSkills: ManagedSkillsListFn;
}

/** The listing body. */
interface SkillListEnvelope { skills: readonly unknown[] }

/** The one request header the route reads: the client's cached validators. */
interface SkillListInput { ifNoneMatch: string | undefined }

type SkillListSpec = JsonRouteSpec<SkillListInput, RouteReply<SkillListEnvelope>, SkillListRouteDeps, SkillRoutePrincipal> & { readHeaders: readonly string[] };

/**
 * The weak validator over the exact body bytes: `W/"<sha256 base64url>"`, byte-identical to the
 * Node `createHash` value clients already cache. Web Crypto, so the spec stays universal.
 * @complexity O(n) in the body size.
 */
async function weakBodyEtag({ body }: { body: string }, _optional: Record<string, never> = {}): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(body));
  // SHA-256 is always 32 bytes, so spreading here has a fixed, small argument count.
  const hash = btoa(String.fromCharCode(...new Uint8Array(digest))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  return `W/"${hash}"`;
}

/**
 * The host's listing; its `ToolInputError` (named duplicate folders) is safe to show verbatim under
 * the former caller disclosure policy. This route records folder details privately and retains
 * the duplicate-name recovery instructions. @complexity O(1) plus the listing.
 */
async function listSkills({ deps }: { deps: SkillListRouteDeps }, { reporter }: { reporter?: Pick<ErrorReporter, "record"> | undefined } = {}): Promise<readonly unknown[]> {
  try {
    return await deps.listManagedSkills();
  } catch (error) {
    // C-001 requires the named duplicate folders; only the discovery owner marks this safe.
    // Keep those names in the incident so an operator can locate both folders without exposing paths in the response.
    if (error instanceof ToolInputError) rejectRoute({ status: 500, error: recordFailureCopy({ error: error, step: "List installed skills", operation: "http.route", message: "Could not list skills. Check for duplicate names in the installed skills." }, { reporter }), code: "INTERNAL_ERROR" });
    throw error;
  }
}

/** The listing spec, opted into the one request header it reads. */
export const skillListRoute: SkillListSpec = {
  readHeaders: ["if-none-match"],
  method: "get",
  path: "/api/admin/v1/workspaces/:workspaceId/skills",
  parse: (raw) => ok({ value: { ifNoneMatch: raw.headers?.["if-none-match"] } }),
  handle: async ({ input, deps, authorize }, { reporter } = {}) => {
    if (!authorize) throw new Error("skills admin route has no authorizer");
    // The listing deliberately names neither an entity type nor an entity id.
    await authorize({ permission: "admin.assistant.use" });
    const body = { skills: await listSkills({ deps }, { reporter }) };
    const etag = await weakBodyEtag({ body: JSON.stringify(body) });
    const headers = { "Cache-Control": "private, no-cache", ETag: etag, Vary: "Cookie" };
    // Not Express's req.fresh: fetch adds `Cache-Control: no-cache` to any request that carries
    // If-None-Match (Fetch spec), and `fresh` reads that as a reload, so it would never send 304.
    if (input.ifNoneMatch?.split(",").some((tag) => tag.trim() === etag)) return ok({ value: routeReply<SkillListEnvelope>({ status: 304, headers }) });
    return ok({ value: routeReply<SkillListEnvelope>({ status: 200, body, headers }) });
  },
};
