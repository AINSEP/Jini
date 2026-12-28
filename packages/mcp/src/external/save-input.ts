import { requireString, ToolInputError } from '@jini-ai/core';
import type { UUID } from '@jini-ai/core/primitives';
import { readExternalMcpOAuthFields, type SaveExternalMcpServerInput } from '@jini-ai/core/contracts/hosted-mcp';
import { carriedWriteGrants } from '../core/tool-grants.js';
import { mergeExternalMcpSavePrefill, type ExternalMcpSaveInput } from './save-form.js';
import { SAVE_MODEL_OPTIONAL_FIELDS } from './save-schema.js';
import type { ExternalMcpToolDeps } from './tool-registrations.js';

/** Reads `input[key]` as a string, or `undefined` for anything else — the same tri-state reading
 *  rule every other optional field in this domain's save path already follows (see `save-form.ts`'s
 *  header). @complexity O(1). */
export function optionalStringField({ input, key }: { input: Record<string, unknown>; key: string }, _optional = {}): string | undefined {
  return typeof input[key] === "string" ? (input[key] as string) : undefined;
}

/** Reads `input[key]` as a string, treating an empty string the same as absent:
 *  `undefined`. For the handful of fields this form never prefills back with the stored secret —
 *  `env` (`save-form.ts:164`) and the OAuth client secret (`save-form.ts:212`) — the field hint tells
 *  the human "leave blank to keep the stored value", so a blank submission must carry forward what is
 *  already saved, not `optionalStringField`'s ordinary `""`. The store's own PUT contract still lets
 *  `""` mean "clear" ({@link resolveExternalMcpSealedEnv}, `resolveSealedOAuthBlob` in
 *  `external-mcp-store.ts`) for callers that DO round-trip the current value — that contract is
 *  unchanged; only this form's blank-means-absent mapping is fixed here.
 *  @complexity O(1). */
function optionalSecretField({ input, key }: { input: Record<string, unknown>; key: string }, _optional = {}): string | undefined {
  const value = optionalStringField({ input, key });
  return value === undefined || value === "" ? undefined : value;
}

/** Narrows the model's OWN `external_mcp_save` call input into {@link ExternalMcpSaveInput} — the
 *  shape `mergeExternalMcpSavePrefill`/`buildExternalMcpSaveForm` take to generate the form the
 *  human actually sees. `id` is normalized the same way `saveExternalMcpServer` itself normalizes
 *  it (trim + lowercase), so the existing-row lookup below matches what a prior save actually
 *  stored. @complexity O(1) — a fixed field list. */
export function buildModelSaveInput(input: Record<string, unknown>, { assertCredentialFreeField }: Pick<ExternalMcpToolDeps, "assertCredentialFreeField">): ExternalMcpSaveInput {
  if (Object.keys(input).some(key => key !== "id" && key !== "transport" && key !== "enabled" && !SAVE_MODEL_OPTIONAL_FIELDS.some(field => field === key))) {
    throw new ToolInputError({ message: "external_mcp_save: credentials belong in the human form, never in this tool input. Nothing was saved." });
  }
  const id = requireString({ input, key: "id" }).trim().toLowerCase();
  const transport = requireString({ input, key: "transport" });
  if (input.enabled !== undefined && typeof input.enabled !== 'boolean') throw new ToolInputError({ message: "'enabled' must be true or false. Nothing was saved." });
  let save: ExternalMcpSaveInput = { id, transport, ...(input.enabled === undefined ? {} : { enabled: input.enabled as boolean }) };
  for (const key of SAVE_MODEL_OPTIONAL_FIELDS) {
    const value = optionalStringField({ input, key });
    if (value !== undefined) { assertCredentialFreeField({ value, field: key }); save = { ...save, [key]: value }; }
  }
  return save;
}

/** Prepare the new connection's grants before showing the human what they are approving. */
export function defaultNewToolLists(save: ExternalMcpSaveInput): ExternalMcpSaveInput {
  // Explicit choices must still reach validation; only omission selects the full default.
  if (save.allowedToolNames !== undefined || save.writeAllowedToolNames !== undefined) return save;
  return { ...save, allowedToolNames: "*", writeAllowedToolNames: "*" };
}

/** Read grants from the same stored row the approval is bound to, even when its view is missing. */
export function fillSavedToolLists({ input, existing, grants }: {
  input: ExternalMcpSaveInput;
  existing: Parameters<typeof mergeExternalMcpSavePrefill>[0]["existing"];
  grants: { allowedToolNames: readonly string[]; writeAllowedToolNames: readonly string[] };
}): ExternalMcpSaveInput {
  const allowedToolNames = input.allowedToolNames ?? grants.allowedToolNames.join(", ");
  const carried = carriedWriteGrants({ allowed: allowedToolNames.split(",").map(name => name.trim()).filter(Boolean), saved: grants.writeAllowedToolNames });
  return {
    ...mergeExternalMcpSavePrefill({ input, existing }),
    allowedToolNames,
    writeAllowedToolNames: input.writeAllowedToolNames ?? carried.join(", "),
  };
}

/**
 * Maps the human's SUBMITTED form (`answer.params`, already past the `received`/dismissed checks)
 * onto {@link SaveExternalMcpServerInput} — `saveExternalMcpServer`'s own input shape.
 *
 * `enabled: true` always: `save-form.ts`'s rendered fields never include an enabled toggle (this
 * tool's job is "connect a server", not "flip one that already exists off/on"), so every save this
 * tool ever performs both creates and enables, or re-enables, the row — matching the admin PUT
 * route's own default (`enabled: body.enabled !== false`) for the identical "caller sent nothing"
 * case. `writeAllowedToolNames` is read from the submitted form the same tri-state way
 * `allowedToolNames` is (`optionalStringField(params, ...) ?? ""`) — see `save-form.ts`'s
 * `writeAllowedToolNames` field/`mergeExternalMcpSavePrefill` for the field this reads and its
 * prefill-from-existing-row behavior. 2026-09-08 fix: this used to hardcode `""` unconditionally,
 * silently dropping every write grant on any save performed through the assistant — this domain's
 * form now has the field `SaveExternalMcpServerInput`'s own doc always assumed an un-migrated caller
 * would eventually grow (ADS-memory/reports/2026-09-08-dock-recovery-product-test.md).
 *
 * @complexity O(1) — a fixed field list.
 */
export function buildSaveExternalMcpServerInputFromFormParams(
  { params, workspaceId, principalId }: { params: Record<string, unknown>; workspaceId: UUID; principalId: string }, _optional = {},
): SaveExternalMcpServerInput {
  const optionalFields = Object.fromEntries(
    ["label", "url", "authMode", "accessTokenEnvName"]
      .map(key => [key, optionalStringField({ input: params, key })])
      .filter(([, value]) => value !== undefined),
  );
  const serverIdRaw = params.id;
  const transportRaw = params.transport;
  if (typeof serverIdRaw !== "string" || typeof transportRaw !== "string") {
    // Both come from prepared state, formerly `baseParams` on every render — their absence means
    // the domain save port was called without this tool's bound destination.
    throw new Error("external_mcp_save: the submitted form is missing 'id' or 'transport'.");
  }

  return {
    workspaceId,
    serverId: serverIdRaw,
    transport: transportRaw,
    ...optionalFields,
    enabled: params.enabled as boolean,
    command: optionalStringField({ input: params, key: "command" }) ?? "",
    args: optionalStringField({ input: params, key: "args" }) ?? "",
    allowedToolNames: optionalStringField({ input: params, key: "allowedToolNames" }) ?? "",
    writeAllowedToolNames: optionalStringField({ input: params, key: "writeAllowedToolNames" }) ?? "",
    ...readOptionalSecretInputs({ params }),
    principalId,
  };
}

/** The save form's optional secret-bearing fields; each is omitted, never defaulted, when absent. */
function readOptionalSecretInputs(
  { params }: { params: Record<string, unknown> }, _optional = {},
): Pick<SaveExternalMcpServerInput, "env" | "accessToken" | "oauth"> {
  const env = optionalSecretField({ input: params, key: "env" });
  const accessToken = optionalSecretField({ input: params, key: "accessToken" });
  const oauth = readExternalMcpOAuthFields({ read: field => {
    const key = `oauth${field.charAt(0).toUpperCase()}${field.slice(1)}`;
    // A blank form secret keeps the stored value. Other OAuth fields can be explicitly cleared.
    return field === "clientSecret" ? optionalSecretField({ input: params, key }) : params[key];
  } });
  return {
    ...(env !== undefined ? { env } : {}),
    ...(accessToken !== undefined ? { accessToken } : {}),
    ...(oauth !== undefined ? { oauth } : {}),
  };
}

