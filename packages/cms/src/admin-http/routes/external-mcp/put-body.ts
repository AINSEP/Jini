import { ToolInputError } from "@jini-ai/core";
import { readExternalMcpOAuthFields, type SaveExternalMcpOAuthInput, type SaveExternalMcpServerInput } from "@jini-ai/core/contracts/hosted-mcp";
import { parseExpectedVersion } from "@jini-ai/core/optimistic-concurrency";

/**
 * @file The PUT body reader for `external-mcp/put.ts`, moved verbatim from the host route. It runs
 * inside `handle`, after authorization — the hand-written route read the body only once its guard
 * had passed, so a malformed `expectedVersion` from an unauthorized caller is still the 403.
 */

/** The writable fields a PUT carries; the route adds the workspace, server id and principal. */
type ExternalMcpPutFields = Omit<SaveExternalMcpServerInput, "workspaceId" | "serverId" | "principalId" | "provisionedByPluginId">;

/** The plain (non tri-state) field rule for `command`/`args`: absent or null is
 *  `""`. Any other type is refused, because reading it as `""` would clear the stored value and still
 *  answer 200; the list route returns tool names as arrays, so a caller can easily send one back.
 *  @throws {ToolInputError} answered as a 400. @complexity O(1). */
function asStringField({ value, key }: { value: unknown; key: string }, _optional = {}): string {
  if (value === undefined || value === null) return "";
  if (typeof value !== "string") throw new ToolInputError({ message: `'${key}' must be a single string, not a list or other value. Nothing was saved.` });
  return value;
}

/** Carries a string field ONLY when the caller actually sent one, so `undefined` (keep what is
 *  stored) stays distinguishable from `""` (clear it). The `env` rule, applied to every field that
 *  shares its three-way meaning. @complexity O(1). */
function optionalStringField({ value, key }: { value: unknown; key: string }, _optional = {}): Record<string, string> {
  return typeof value === "string" ? { [key]: value } : {};
}

/**
 * The OAuth block of a PUT body.
 *
 * Every member is tri-state for the same reason `env` is: an operator renaming a connection, or
 * toggling it off, sends no OAuth fields at all, and collapsing that into `""` would clear the
 * client id and secret of a working connection. So absent keys are dropped rather than defaulted,
 * and `saveExternalMcpServer` applies the keep/replace/clear rule.
 *
 * `clientSecret` is read here and never written back — no read model in this subsystem returns it.
 *
 * @complexity O(1).
 */
function parseExternalMcpOAuthBody({ rawOAuth }: { rawOAuth: unknown }, _optional = {}): { oauth?: SaveExternalMcpOAuthInput } {
  if (rawOAuth === null || typeof rawOAuth !== "object" || Array.isArray(rawOAuth)) return {};
  const input = rawOAuth as Record<string, unknown>;
  const oauth = readExternalMcpOAuthFields({ read: field => input[field] });
  return oauth === undefined ? {} : { oauth };
}

function parseExternalMcpToolLists(body: Record<string, unknown>): Pick<ExternalMcpPutFields, "allowedToolNames" | "writeAllowedToolNames"> {
  const result: Pick<ExternalMcpPutFields, "allowedToolNames" | "writeAllowedToolNames"> = {};
  for (const key of ["allowedToolNames", "writeAllowedToolNames"] as const) {
    if (body[key] !== undefined) result[key] = asStringField({ value: body[key], key });
  }
  return result;
}

/**
 * This route's writable PUT fields, read off an untyped body in one place. `label`, `url`,
 * `authMode`, `env` and the whole `oauth` block stay spreadable-optional (an absent key vs. an
 * explicit value are different things — see this route's own doc comment on `env`'s three-way
 * meaning); everything else gets its default here.
 *
 * @complexity O(1).
 */
export function parseExternalMcpPutBody({ rawBody }: { rawBody: unknown }, _optional = {}): ExternalMcpPutFields {
  const body = (rawBody ?? {}) as Record<string, unknown>;
  const expectedVersion = parseExpectedVersion({ value: body.expectedVersion });
  return {
    ...(typeof body.label === "string" ? { label: body.label } : {}),
    // Defaulted rather than required so a caller that omits it gets the transport that every row
    // written before a second one existed effectively had, instead of a validation error naming a
    // choice it was never offered.
    transport: typeof body.transport === "string" ? body.transport : "stdio",
    enabled: body.enabled !== false,
    command: asStringField({ value: body.command, key: "command" }),
    // Only meaningful for a remote transport, and tri-state so a stdio-shaped PUT does not clear a
    // stored endpoint.
    ...optionalStringField({ value: body.url, key: "url" }),
    // Absent keeps an existing row's mode rather than silently demoting an OAuth connection to
    // `static_env` — which is what a toggle or rename would otherwise do.
    ...optionalStringField({ value: body.authMode, key: "authMode" }),
    args: asStringField({ value: body.args, key: "args" }),
    // Omission lets the store distinguish a fresh default, an unchanged edit, and a clear.
    ...parseExternalMcpToolLists(body),
    // Deliberately NOT `asStringField` — see this route's doc comment. `undefined` must survive.
    ...optionalStringField({ value: body.env, key: "env" }),
    // Same three-way meaning as `env`, and write-only: no read model returns the token.
    ...optionalStringField({ value: body.accessToken, key: "accessToken" }),
    ...optionalStringField({ value: body.accessTokenEnvName, key: "accessTokenEnvName" }),
    ...parseExternalMcpOAuthBody({ rawOAuth: body.oauth }),
    // The version the tab loaded. Absent is still accepted (the save then compares the version read in
    // the same request); a malformed value is a 400, never read as "no basis".
    ...(expectedVersion === undefined ? {} : { expectedVersion }),
  };
}
