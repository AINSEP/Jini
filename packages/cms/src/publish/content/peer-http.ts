import { orFallbackSync } from "@jini-ai/core/errors/idioms";
import { isNonArrayRecord } from "@jini-ai/core";
import { isIncidentId } from "@jini-ai/core/errors/reporter";
import { PublishContentPeerTransportError } from "./peer-transport-error.js";
import type { PeerCallDeps, PeerEgressRefusal, PeerRequest, PeerTransportCredential, PeerTransportHost } from "./peer-transport.js";
import { peerHostname, peerUrl } from "./peer-url.js";

// A peer's error text can be useful, but another process may echo our Authorization header.
// Keep diagnostics local and fixed: even a bounded excerpt or shape redaction can leak an opaque key.

/**
 * Turns an `EgressRefusedError` into the operator diagnosis this task's brief requires: a message
 * that NAMES `devHostAllowlist` and the exact hostname to add, rather than reading as a generic
 * network error.
 *
 * Why every refusal reaching here is a private-address refusal, by construction — this is the
 * reasoning that lets this function state the cause instead of pattern-matching the message text
 * (which would be fragile and would silently degrade if the wording changed):
 * `client.ts`'s `assertAllowedTarget` refuses exactly three things — a scheme outside
 * `allowedSchemes`, credentials embedded in the URL, and (via `assertNoPrivateAddress`) a
 * non-public resolved address. `normalizePeerBaseUrl` has already refused a non-https URL and a
 * URL carrying userinfo before any peer row could be written, and the peer policy sets
 * `maxRedirects: 0`, so no redirect hop can introduce either. Only the third refusal is reachable.
 *
 * The underlying error's own `callerSafeMessage` is used, never `message`: `message` names the
 * resolved ADDRESS, and echoing that to an operator-facing surface lets a caller who can name any
 * host map internal DNS one request at a time (`errors.ts`'s own reasoning).
 *
 * @complexity O(n) in the base URL length.
 */
export function describePeerEgressRefusal(
  { err, baseUrl, host }: { err: PeerEgressRefusal; baseUrl: string; host: PeerTransportHost },
  _optional = {}
): PublishContentPeerTransportError {
  const hostname = peerHostname({ baseUrl });
  return new PublishContentPeerTransportError({ message: `${err.callerSafeMessage}. '${hostname}' resolves to a private address, so this peer is unreachable ` +
      `until it is added to this deployment's EgressPolicy devHostAllowlist ` +
      `(${host.devHostsSetting}, a comma-separated list of hostnames — add '${hostname}'). ` +
      `This is a deliberate SSRF guard, not a network fault.`, code: "EGRESS_REFUSED", redact: host.redact });
}

/**
 * The single funnel every peer-call failure passes through.
 *
 * @complexity O(n) in the base URL and resulting diagnostic length, including shared redaction.
 */
function toTransportError(
  { err, baseUrl, host }: { err: unknown; baseUrl: string; host: PeerTransportHost },
  _options = {}
): PublishContentPeerTransportError {
  if (err instanceof PublishContentPeerTransportError) return err;
  const refusal = host.asEgressRefusal({ err });
  if (refusal) return describePeerEgressRefusal({ err: refusal, baseUrl, host });
  return new PublishContentPeerTransportError({ message: `the peer at '${peerHostname({ baseUrl })}' could not be reached.${peerNetworkReason({ err })}`, code: "PEER_UNREACHABLE", redact: host.redact });
}

const PEER_NETWORK_REASONS: ReadonlyMap<string, string> = new Map<string, string>([
  ["ECONNREFUSED", " The peer refused the connection; check that it is running and reachable."],
  ...["ENOTFOUND", "EAI_AGAIN"].map(code => [code, " The peer's hostname could not be resolved; check its address and DNS."] as const),
  ...["ETIMEDOUT", "UND_ERR_CONNECT_TIMEOUT"].map(code => [code, " The connection timed out; check the peer and try again."] as const),
  ...["CERT_HAS_EXPIRED", "CERT_NOT_YET_VALID", "DEPTH_ZERO_SELF_SIGNED_CERT", "SELF_SIGNED_CERT_IN_CHAIN",
    "UNABLE_TO_VERIFY_LEAF_SIGNATURE", "ERR_TLS_CERT_ALTNAME_INVALID"]
    .map(code => [code, " The peer's TLS certificate could not be verified; repair its certificate before trying again."] as const),
]);

/** Classify local network codes without exposing messages or credential-bearing causes.
 * @complexity O(1), inspecting at most the error and its immediate cause. */
function peerNetworkReason({ err }: { err: unknown }, _options = {}): string {
  if (typeof err !== "object" || err === null) return "";
  const cause = "cause" in err ? err.cause : undefined;
  const code = "code" in err ? err.code : peerCauseCode({ cause });
  return typeof code === "string" ? PEER_NETWORK_REASONS.get(code) ?? "" : "";
}

/** Inspect only the immediate cause; messages and deeper causes never supply diagnostics. */
function peerCauseCode({ cause }: { cause: unknown }, _options: Record<string, never> = {}): unknown {
  return typeof cause === "object" && cause !== null && "code" in cause ? cause.code : undefined;
}

const PEER_REFUSAL_REASONS: ReadonlyMap<unknown, string> = new Map<unknown, string>([
  ["WORKSPACE_NOT_FOUND", "The destination workspace was not found; check the peer's workspace setting."],
  ["PAYLOAD_TOO_LARGE", "The transfer exceeds the peer's size limit; publish a smaller selection."],
  ["PLAN_STALE", "The destination changed since the plan was checked; check what would change again."],
  ["TOKEN_EXPIRED", "The confirmation expired; check and confirm the publish again."],
  ["TOKEN_ALREADY_REDEEMED", "This confirmation was already used; check the publish result before trying again."],
  ["RESTORE_POINT_UNAVAILABLE", "The peer could not create a restore point; repair its backup storage before publishing."],
  ["BUNDLE_NOT_FOUND", "The staged bundle was not found on the peer; send the selection again."],
]);

/** Keep a live incident id alongside safe typed guidance; never echo unknown server errors.
 * Legacy workspace refusals have no code, so only their exact fixed sentinel is recognised.
 * @complexity O(body bytes), one JSON parse and constant-time map lookups. */
function peerRefusalMessage({ status, bodyText, baseUrl, request }: { status: number; bodyText: string; baseUrl: string; request: PeerRequest }, _options = {}): string {
  let reason = status === 413 ? PEER_REFUSAL_REASONS.get("PAYLOAD_TOO_LARGE") : undefined;
  if (status === 409) reason = "The peer reported a conflict; check what would change again before retrying.";
  // Proxies may return HTML or an empty body; the HTTP status still provides safe guidance.
  const credentialRefusal = orFallbackSync({
    step: "Read peer refusal envelope",
    fallback: undefined,
    work: () => {
      const body = normalizePeerRefusal(JSON.parse(bodyText));
      const refusal = credentialKindRefusalMessage({ status, body, baseUrl });
      if (refusal) return refusal;
      reason = peerBodyRefusalReason({ status, body }) ?? reason;
      const errorId = peerIncidentId({ body });
      reason = [reason, errorId].filter(Boolean).join(" ") || undefined;
      return undefined;
    },
  });
  if (credentialRefusal) return credentialRefusal;
  return `the peer refused ${request.method} ${peerSafePath({ path: request.path })} with HTTP ${status}${reason ? `. ${reason}` : ""}`;
}

/** A pull's blob name comes from the peer's manifest, so anything but a sha256 is not repeated.
 *  @complexity O(path length). */
function peerSafePath({ path }: { path: string }, _options = {}): string {
  return path.replace(/\/blobs\/(?!probe$|[a-f0-9]{64}$)[^/]*$/, "/blobs/(unrecognised)");
}

/** Project nested errors into the same narrow refusal path used for legacy replies. */
function normalizePeerRefusal(body: unknown): unknown {
  const outer = { value: body };
  if (!isNonArrayRecord(outer)) return body;
  const nested = { value: outer.value.error };
  if (!isNonArrayRecord(nested)) return body;
  const { code, message, details, errorId } = nested.value;
  const detailRecord = { value: details };
  const detailId = isNonArrayRecord(detailRecord) ? detailRecord.value.errorId : undefined;
  return { code, error: message, details, errorId: [outer.value.errorId, errorId, detailId].find(value => typeof value === "string") };
}

/** UUIDs are the incident envelope contract; do not turn an arbitrary peer field into prose. */
// The engine's `ERR-…` ids pass too.
function peerIncidentId({ body }: { body: unknown }, _options = {}): string | undefined {
  if (typeof body !== "object" || body === null || !("errorId" in body)) return undefined;
  if (typeof body.errorId !== "string") return undefined;
  if (!isIncidentId(body.errorId) && !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(body.errorId)) return undefined;
  return `(error id ${body.errorId})`;
}

/** Prefer a recognised code to the exact legacy sentinel; upstream prose is never returned. */
function peerBodyRefusalReason(
  { status, body }: { status: number; body: unknown },
  _options: Record<string, never> = {}
): string | undefined {
  if (typeof body !== "object" || body === null) return undefined;
  const storageReason = peerStorageRefusalReason({ body });
  if (storageReason) return storageReason;
  if ("code" in body) {
    const reason = PEER_REFUSAL_REASONS.get(body.code);
    if (reason) return reason;
  }
  if (status === 404 && "error" in body && body.error === "workspace was not found") {
    return PEER_REFUSAL_REASONS.get("WORKSPACE_NOT_FOUND");
  }
  return undefined;
}

const PEER_DISK_REFUSALS: ReadonlyMap<unknown, RegExp> = new Map<unknown, RegExp>([
  ["INSUFFICIENT_STORAGE", /^The server's disk is almost full \(\d+ MB free, needs \d+ MB\) — free space or grow the disk\.$/],
  ["MEDIA_STORAGE_FULL", /^The server ran out of disk space while saving this file \(needs \d+ MB(?:, \d+ MB free)?\)\. Free space or grow the disk\.$/],
]);

/** The disk refusal's closed grammar carries operator detail without accepting arbitrary peer prose. */
function peerStorageRefusalReason({ body }: { body: object }, _options = {}): string | undefined {
  if (!("code" in body) || !("error" in body) || typeof body.error !== "string") return undefined;
  return PEER_DISK_REFUSALS.get(body.code)?.test(body.error) ? body.error : undefined;
}

/** Per-request timeout for a peer call. A bundle POST is the slow one; 60 s is generous for an API
 *  call and still bounded, so a wedged peer cannot hold an admin request open indefinitely. */
export const PEER_REQUEST_TIMEOUT_MS = 60_000;

/**
 * One authenticated call to a peer route; share uploads reuse this credential/egress owner.
 *
 * @param path - An absolute route path on the peer, already carrying the peer's OWN workspace id.
 * @returns The parsed JSON body.
 * @throws {PublishContentPeerTransportError} for every failure class — see {@link toTransportError}.
 * @complexity O(1) plus one network round trip and one JSON parse of the response.
 */
export async function callPeer(
  { deps, request }: {
    deps: Pick<PeerCallDeps<string>, "httpClient" | "credential"> & { readonly host: PeerTransportHost };
    request: PeerRequest;
  },
  _optional = {}
): Promise<unknown> {
  const { baseUrl, apiKey } = deps.credential;
  let response;
  try {
    const payload = peerRequestPayload({ request });
    response = await deps.httpClient.send({
      method: request.method,
      url: peerUrl({ baseUrl, path: request.path }),
      headers: {
        // The ONE place the resolved credential is used, and it is deliberately incurious about
        // which kind it got. Two reach here (`features/publish-content/destination-credential.ts`):
        // an explicitly-configured peer's API key, which `dev-auth.ts`'s
        // `API_KEY_AUTHORIZATION_PATTERN` accepts as `Bearer <raw-key>` and whose grants come from
        // its own issuance snapshot (plan §1.2); and a connected destination's short-lived
        // publishing session token, which the destination's `requirePublishTrust` gate recognises
        // ahead of the admin session gate. Both are `Bearer <opaque>` on the wire, so there is
        // still no transport-specific auth mechanism here to get wrong.
        authorization: `Bearer ${apiKey}`,
        ...payload.headers,
      },
      ...payload.content,
      ...(request.signal === undefined ? {} : { signal: request.signal }),
      timeoutMs: PEER_REQUEST_TIMEOUT_MS,
      // Publishing can carry a 96 MB bundle. Keep the feature's intended 60 s
      // total budget explicit; the egress policy's 30 s limit is socket inactivity.
      totalDeadlineMs: PEER_REQUEST_TIMEOUT_MS,
    });
  } catch (err) {
    throw toTransportError({ err, baseUrl, host: deps.host });
  }

  if (response.status < 200 || response.status >= 300) {
    const message = peerRefusalMessage({ status: response.status, bodyText: response.bodyText, baseUrl, request });
    throw new PublishContentPeerTransportError({ message, code: "PEER_REJECTED", redact: deps.host.redact }, { peerStatus: response.status });
  }

  if (response.status === 204) return undefined;
  try {
    return JSON.parse(response.bodyText);
  } catch {
    throw new PublishContentPeerTransportError({ message: `the peer's response to ${request.method} ${request.path} was not JSON — is '${peerHostname({ baseUrl })}' a ${deps.host.productName} instance?`, code: "PEER_RESPONSE_INVALID", redact: deps.host.redact });
  }
}

/** The operator's sentence for the fixed credential-kind refusal, in place of the raw JSON body.
 *  @complexity O(1). */
function credentialKindRefusalMessage({ status, body, baseUrl }: { status: number; body: unknown; baseUrl: string }, _optional = {}): string | undefined {
  const candidate = body as { details?: { reason?: unknown } } | null;
  if (status !== 403 || candidate?.details?.reason !== "credential_kind_not_permitted") return undefined;
  return (
    `${baseUrl} only accepts "Overwrite on live" from a computer connected to it, not from a saved API key. ` +
    `Connect this computer to ${baseUrl}, then publish again.`
  );
}

/** Builds a peer route path under the peer's OWN workspace id. Never this instance's — a peer's
 *  workspace id is stored on the row precisely because the two are unrelated identifiers.
 *  @complexity O(1). */
export function peerRoute({ credential, suffix }: { credential: PeerTransportCredential; suffix: string }, _optional = {}): string {
  return `/api/admin/v1/workspaces/${encodeURIComponent(credential.remoteWorkspaceId)}/publish-content${suffix}`;
}

/** @complexity O(1). */
export function requireObject(
  { value, what, baseUrl, host }: { value: unknown; what: string; baseUrl: string; host: PeerTransportHost },
  _optional = {}
): Record<string, unknown> {
  const candidate = { value };
  if (!isNonArrayRecord(candidate)) {
    throw new PublishContentPeerTransportError({ message: `the peer's ${what} response was not an object — is '${peerHostname({ baseUrl })}' a ${host.productName} instance?`, code: "PEER_RESPONSE_INVALID", redact: host.redact });
  }
  return candidate.value;
}

/** Archive bytes take precedence over JSON when both fields are supplied. */
function peerRequestPayload({ request }: { request: { body?: unknown; archive?: Uint8Array } }, _optional: Record<string, never> = {}): {
  headers: Record<string, string>; content: { body?: string | Uint8Array };
} {
  if (request.archive !== undefined) return { headers: { "content-type": "application/zip" }, content: { body: request.archive } };
  if (request.body === undefined) return { headers: {}, content: {} };
  return { headers: { "content-type": "application/json" }, content: { body: JSON.stringify(request.body) } };
}
