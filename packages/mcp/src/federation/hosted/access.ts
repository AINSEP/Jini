import { firstUnlistedWriteIndex } from "../../core/tool-grants.js";
export { firstUnlistedWriteIndex } from "../../core/tool-grants.js";
import { REMOTE_TOOL_NAME_PATTERN } from "../remote-tool-name.js";
/** Shared external-MCP access vocabulary and pure row projections. Persistence remains in the
 * external-MCP service and is supplied to plugin consumers through their MCP port. */
import { createHash } from "node:crypto";
import { ToolInputError } from "@jini-ai/core";
import type { ISODateTime } from "@jini-ai/core/primitives";
import type { ExternalMcpAccessSnapshot, ExternalMcpServerRecord, SaveExternalMcpServerInput } from "@jini-ai/core/contracts/hosted-mcp";
import { ExternalMcpValidationError } from "./validation-error.js";

/** Only source identity is hashed; credentials are represented by their existing ciphertext. */
interface ExternalMcpAdmissionSource {
  readonly createdAt: ISODateTime;
  readonly transport: string;
  readonly url: string | null;
  readonly command: string | null;
  readonly args: string | null;
  readonly cwd?: string | null | undefined;
  readonly authMode: string;
  readonly sealedEnv: { readonly ciphertext: string } | null;
  readonly sealedOAuth: { readonly ciphertext: string } | null;
}

type ExternalMcpAccessRecord = ExternalMcpAdmissionSource & Omit<ExternalMcpAccessSnapshot, "admissionRevision">;

const MAX_GRANT_LIST_BYTES = 64 * 1024;
// Match only the old writer's values, so malformed rows never gain access.
function isMalformedGrantList(parsed: unknown): boolean {
  return !Array.isArray(parsed) || !parsed.every(v => typeof v === "string");
}

/** Decode stored list columns; strict grant readers refuse malformed state. O(n) JSON bytes. */
/** @agent-note Pure decode of a saved JSON list column. Strict mode throws `ToolInputError` (model-facing, neutral wording); non-strict fails closed to `[]`. */
export function parseExternalMcpJsonArray({ raw }: { raw: unknown }, { strict = false }: { strict?: boolean | undefined } = {}): string[] {
  if (raw === null) return [];
  try {
    const parsed: unknown = typeof raw === "string" ? JSON.parse(raw) : raw;
    if (strict && isMalformedGrantList(parsed)) throw new Error("malformed");
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === "string") : [];
  } catch {
    if (strict) throw new ToolInputError({ message: "The plugin connection has an unreadable tool list. Save its tool list again before enabling it." });
    return [];
  }
}

/**
 * A connection's "admitted under this" fingerprint — what `revocation.ts`'s per-call
 * gate compares a roster connection's row against to catch a delete-then-recreate, a
 * url/command/args/transport/authMode edit, or a rotated/cleared static credential, none of
 * which re-admit an already-running connection (the registry is append-only;
 * `../reload.ts` never re-admits an admitted id).
 *
 * `sealedEnv`'s CIPHERTEXT is included: a `static_env`/`stdio` credential is
 * resealed only when an operator actually submits a new `env` block — an ordinary toggle/rename
 * leaves `env` undefined and carries the existing seal through byte-for-byte (see
 * `resolveExternalMcpSealedEnv`'s `rawEnv === undefined` branch), so the ciphertext is stable across
 * cosmetic saves and only moves when the credential itself is rotated or cleared. On `static_env`
 * rows, `sealedOAuth` holds the dedicated static access token and follows the same preservation rule,
 * so its ciphertext is included too. On OAuth rows it is excluded: re-sealing on token refresh must
 * not refuse an otherwise valid connection.
 *
 * Otherwise deliberately narrow: `label`, `enabled`, both grant lists, OAuth status/expiry/tokens,
 * and `updatedAt` are excluded, because none of them identify WHERE or via WHAT credentials a call
 * reaches the remote, and including any of them would flip the revision on a toggle or a token
 * refresh that must not refuse an already-admitted tool. `createdAt` is included so a delete +
 * re-create under the same id (same url/command, different row) still changes the revision.
 *
 * Hashed rather than kept as plain text, because a hosted row's `url` can itself carry a bearer
 * token as a query parameter — this value is compared, logged, and passed to a model-facing gate, so
 * it must never be a place a credential could leak through.
 *
 * @complexity O(1).
 * @overallScore 100
 */
/** @agent-note Saved/compared format: sha256 hex over the exact JSON array below. Preserve the legacy bytes for rows without cwd; existing approvals and per-call gates compare them. */
export function externalMcpAdmissionRevision(
  record: ExternalMcpAdmissionSource,
): string {
  return createHash("sha256")
    .update(
      JSON.stringify([
        record.createdAt,
        record.transport,
        record.url,
        record.command,
        record.args,
        record.authMode,
        record.sealedEnv?.ciphertext ?? null,
        record.authMode === "static_env" ? (record.sealedOAuth?.ciphertext ?? null) : null,
        // Only configured directories extend the fingerprint, preserving all legacy hashes.
        ...(record.cwd == null ? [] : [record.cwd]),
      ]),
    )
    .digest("hex");
}

/** Capture the source identity, exact previous grants and their decision, excluding token-refresh metadata.
 * @agent-note Canonical saved representation: JSON-serializable with this stable key order. Approval
 * revalidation compares JSON.stringify output byte-for-byte; a second host's projection must too.
 * @returns A detached approval snapshot containing no credential bytes.
 * @complexity O(a+w) in the bounded grant lists; no I/O.
 */
/** @agent-note Pure, no I/O. One of the six `hostedMcpProjections`; the repository's compare-and-set compares its output field-for-field. */
export function externalMcpAccessSnapshot({ record }: { record: ExternalMcpAccessRecord }, _options = {}): ExternalMcpAccessSnapshot {
  return { admissionRevision: externalMcpAdmissionRevision(record), enabled: record.enabled,
    allowedToolNames: record.allowedToolNames, writeAllowedToolNames: record.writeAllowedToolNames,
    writeGrantsUpdatedByPrincipalId: record.writeGrantsUpdatedByPrincipalId, writeGrantsUpdatedAt: record.writeGrantsUpdatedAt,
    provisionedByPluginId: record.provisionedByPluginId };
}

// The old store always serialized empty arrays as "[]". A distinct value lets deliberate clears
// survive the legacy default without a new column on each host's schema. The difference has to be in
// the parsed value, not its spelling: a jsonb column returns "[ ]" as "[]". The empty string is no
// tool's name, so a reader that does not know the marker still grants nothing.
const NO_TOOL_MARKER = "";
const EXPLICIT_EMPTY_ALLOWLIST = JSON.stringify([NO_TOOL_MARKER]);
/** The spelling-only marker rows were saved with before. It still reads as no tools. */
const SPELLED_EMPTY_ALLOWLIST = "[ ]";

export function serializeExternalMcpGrants({ allowedToolNames, writeAllowedToolNames }: {
  allowedToolNames: readonly string[]; writeAllowedToolNames: readonly string[];
}): { allowedToolNames: string; writeAllowedToolNames: string } {
  return {
    allowedToolNames: allowedToolNames.length === 0 ? EXPLICIT_EMPTY_ALLOWLIST : JSON.stringify(allowedToolNames),
    writeAllowedToolNames: JSON.stringify(writeAllowedToolNames),
  };
}

/** The columns a save that names no grants writes back, with an old "[ ]" rewritten so that it
 * still means no tools after a JSON round trip. @complexity O(1). */
export function carryExternalMcpGrantColumns({ allowedToolNames, writeAllowedToolNames }: {
  allowedToolNames: string | null; writeAllowedToolNames: string | null;
}): { allowedToolNames: string | null; writeAllowedToolNames: string | null } {
  return {
    allowedToolNames: allowedToolNames === SPELLED_EMPTY_ALLOWLIST ? EXPLICIT_EMPTY_ALLOWLIST : allowedToolNames,
    writeAllowedToolNames,
  };
}

function isLegacyEmptyList(raw: unknown): boolean {
  // Match only the old writer's values, so malformed rows never gain access.
  // JSONB drivers may return the decoded form of the same list.
  return raw === null || raw === "[]" || (Array.isArray(raw) && raw.length === 0);
}

/** Parses a row's two grant lists the same way {@link resolveExternalMcpConfig} does — shared so
 *  admission and `revocation.ts`'s per-call re-check can never silently disagree about
 *  what a malformed list means (both fail closed to `[]`).
 *  @agent-note With `{ strict: true }` (grant planning) an unreadable list throws; it never reads as
 *  an empty or fresh grant.
 *  @complexity O(n) in the size of the two JSON blobs. */
/** @agent-note Pure. Admission and the per-call gate must both use this function so a malformed list means the same thing to both. */
export function readExternalMcpToolGrants(
  record: { allowedToolNames: unknown; writeAllowedToolNames: unknown },
  options: { strict?: boolean } = {},
): { allowedToolNames: string[]; writeAllowedToolNames: string[] } {
  // Legacy rows with no grants used the same representation for default and deliberate empties.
  if (isLegacyEmptyList(record.allowedToolNames) && isLegacyEmptyList(record.writeAllowedToolNames)) {
    return { allowedToolNames: ["*"], writeAllowedToolNames: ["*"] };
  }
  const names = (raw: unknown) => parseExternalMcpJsonArray({ raw }, { strict: options.strict })
    .filter(name => name !== NO_TOOL_MARKER);
  return { allowedToolNames: names(record.allowedToolNames), writeAllowedToolNames: names(record.writeAllowedToolNames) };
}

function assertGrantListSize(bytes: number, field: string): void {
  // Bound grant payloads independently of the number of names in a verified catalog.
  if (bytes > MAX_GRANT_LIST_BYTES) {
    throw new ExternalMcpValidationError(`tool grants may be at most ${MAX_GRANT_LIST_BYTES} bytes`, field);
  }
}

/** Validate already-decoded names using the save path's charset, size bound and dedup rule.
 * @agent-note What this throws, the paired `classifyError` must call 'validation'; its message is the
 * model-facing repair reason, so it must stay public-safe (consumers still pass it through core redaction).
 * @throws ExternalMcpValidationError for a refused name or an oversized grant list.
 * @complexity O(names), no I/O.
 */
/** @agent-note Pure. Throws only the canonical `ExternalMcpValidationError`, which plugin `classifyError` and sign-in refusal recognize. */
export function validateExternalMcpToolNames({ names, field }: { names: readonly string[]; field: string }, _options = {}): string[] {
  // A full grant includes tools first advertised after setup. It is only valid on its own.
  if (names.length === 1 && names[0] === "*") return ["*"];
  let bytes = 2; // JSON array brackets. Valid names are ASCII and require no escaping.
  for (const name of names) {
    bytes += name.length + 3; // Two quotes and a separator, including a spare byte for the last name.
    // Bound the submitted payload before deduplication so repetition cannot bypass the limit.
    assertGrantListSize(bytes, field);
    if (!REMOTE_TOOL_NAME_PATTERN.test(name)) {
      throw new ExternalMcpValidationError(
        `'${name}' is not a valid MCP tool name, so the trust tier would refuse it on connect`,
        field,
      );
    }
  }
  return [...new Set(names)];
}

/**
 * Splits an operator's comma-separated list of remote tool names, shared by {@link
 * parseAllowedToolNames} and {@link parseWriteAllowedToolNames} — the two lists use the identical
 * charset, size bound and dedup rule, and differ only in which field a rejection names.
 *
 * An empty result is a legitimate, meaningful value on either list — it yields a server that
 * contributes (or write-authorizes) zero tools — so it is returned rather than rejected. That is the
 * safe direction and matches `trust.ts` R2's default-deny posture.
 *
 * @throws {ExternalMcpValidationError} On a name the trust tier would refuse anyway, so the operator
 * learns at save time instead of discovering an unexplained absence after a restart.
 * @complexity O(n) in the number of names.
 */
function parseToolNameList(raw: string, field: string): string[] {
  assertGrantListSize(Buffer.byteLength(raw), field);
  const names = raw
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part.length > 0);

  return validateExternalMcpToolNames({ names, field });
}

/**
 * Splits an operator's comma-separated allowlist of remote tool names.
 *
 * @throws {ExternalMcpValidationError} See {@link parseToolNameList}. `field` is `"allowedToolNames"`.
 * @complexity O(n) in the number of names.
 * @overallScore 100
 */
export function parseAllowedToolNames({ raw }: { raw: string }, _optional: Record<string, never> = {}): string[] {
  return parseToolNameList(raw, "allowedToolNames");
}

/**
 * Splits an operator's comma-separated list of remote tool names separately authorized to write —
 * `trust.ts` R3's override, checked only after {@link parseAllowedToolNames}'s allowlist passes (see
 * {@link assertWriteAllowlistSubset}).
 *
 * @throws {ExternalMcpValidationError} See {@link parseToolNameList}. `field` is
 * `"writeAllowedToolNames"`.
 * @complexity O(n) in the number of names.
 * @overallScore 100
 */
export function parseWriteAllowedToolNames({ raw }: { raw: string }, _optional: Record<string, never> = {}): string[] {
  return parseToolNameList(raw, "writeAllowedToolNames");
}

/**
 * A tool may be write-authorized only if it is ALSO allowlisted. Enforced at save time so an
 * operator learns of the mistake immediately rather than the entry sitting inert (or, worse, being
 * misread as intentional) until a boot-time report surfaces it.
 *
 * @throws {ExternalMcpValidationError} Naming the first write-authorized tool absent from the
 * allowlist, with `field === "writeAllowedToolNames"`.
 * @complexity O(n) in the number of write-authorized names.
 */
export function assertWriteAllowlistSubset(writeAllowedToolNames: readonly string[], allowedToolNames: readonly string[]): void {
  const invalid = firstUnlistedWriteIndex({ writeAllowedToolNames, allowedToolNames });
  if (invalid !== -1) {
    throw new ExternalMcpValidationError(
      `'${writeAllowedToolNames[invalid]}' is authorized to write but is not in the allowlist — a tool must be allowlisted before it can be write-authorized`,
      "writeAllowedToolNames",
    );
  }
}

/** Whether two tool-name lists name the same SET of tools, ignoring order — the write list is a set
 *  of operator decisions, not an ordered sequence, so a save that re-sends the same names in a
 *  different order must not read as a change. Used only to decide whether {@link
 *  resolveWriteGrantAttribution} owes a new attribution.
 *  @complexity O(n) in the longer list. */
function toolNameSetsEqual(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  const setB = new Set(b);
  return a.every((name) => setB.has(name));
}

/**
 * Resolves the two write-grant attribution columns for one save.
 *
 * Written ONLY when {@link writeAllowedToolNames}'s contents actually change — compared as a set
 * against whatever the row already has — so a save that merely renames a connection or flips
 * `enabled` does not stamp a new "authorized by / on" over an untouched grant. An older caller
 * without a principal still gets the correct grant, with no actor attributed to the decision.
 *
 * @complexity O(n) in the length of the longer list (via {@link toolNameSetsEqual}).
 */
export function resolveWriteGrantAttribution({ input, writeAllowedToolNames, existing, nowIso }: { input: Pick<SaveExternalMcpServerInput, "principalId">; writeAllowedToolNames: readonly string[]; existing: ExternalMcpServerRecord | null; nowIso: ISODateTime }, _optional = {}
): Pick<ExternalMcpServerRecord, "writeGrantsUpdatedByPrincipalId" | "writeGrantsUpdatedAt"> {
  const previousWriteAllowedToolNames = existing ? readExternalMcpToolGrants(existing).writeAllowedToolNames : [];
  if (toolNameSetsEqual(previousWriteAllowedToolNames, writeAllowedToolNames)) {
    return {
      writeGrantsUpdatedByPrincipalId: existing?.writeGrantsUpdatedByPrincipalId ?? null,
      writeGrantsUpdatedAt: existing?.writeGrantsUpdatedAt ?? null,
    };
  }
  return { writeGrantsUpdatedByPrincipalId: input.principalId ?? null, writeGrantsUpdatedAt: nowIso };
}
