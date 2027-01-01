import { settleTracker } from '@jini-ai/core/errors/idioms';
import { redactThrownText, withPrivateCause } from '@jini-ai/core/redaction';
import { ToolInputError } from "@jini-ai/core";
import type { HttpRequest, HttpResponse } from "@jini-ai/core/primitives";
import {
  OriginNotVerifiedError,
  type OriginRegistryPort,
} from "@jini-ai/core/contracts/server/verified-origin";
import { readPageBodyOptions, shapePageBody, DEFAULT_MAX_BODY_BYTES, MAX_MAX_BODY_BYTES, type PageBodyOptions } from "./page-body.js";
import { SameOriginPathError as PublishedPagePathError } from "./path-guard.js";
import { toCookieShapes } from "./cookie-shapes.js";
import type { PublishedPageResult } from "./published-page.js";
import { resolveSitePath } from "./site-path-policy.js";

/** One publish-peer row as far as live-origin selection reads it; `sealed` is null for an unkeyed row. */
export interface LivePeerRow { readonly baseUrl: string; readonly sealed: unknown }
type KnownLiveAddress = string | { readonly url: string; readonly publishedAt?: string };

/** The publish-history slice this file reads: distinct live URLs recorded for one workspace. */
export interface LivePublishHistory {
  listLiveUrls(input: { workspaceId: string }): Promise<readonly string[]>;
  /** The latest successful publish timestamp for each distinct URL, when the host has it. */
  listLiveUrlPublications?(input: { workspaceId: string }): Promise<readonly KnownLiveAddress[]>;
}
/** The peer-repository slice this file reads. */
export interface LivePeerRepo { listByWorkspace(input: { workspaceId: string }): Promise<readonly LivePeerRow[]> }
/**
 * The host's publish-peer rule: which unkeyed row is the connected destination. The returned row is
 * compared by identity against the rows it was handed, so it must be one of them, never a copy.
 */
export interface LiveOriginPolicy {
  selectConnectedDestination(required: { rows: readonly LivePeerRow[] }, _optional?: Record<string, never>): LivePeerRow | null;
}
/** The guarded HTTP client slice this file calls: one request, one bounded response. */
export interface LiveHttpClient { send(request: HttpRequest): Promise<HttpResponse> }
/** Recognizes the host egress guard's refusal; only its caller-safe text reaches the model. */
export type LiveEgressRefusal = (error: unknown) => error is { callerSafeMessage: string };

/** Read ports only; missing ports on a test/older composition do not invent an address. */
export interface LiveOriginSourceDeps {
  workspaceId: string;
  publishContentPeerRepo?: LivePeerRepo;
  publishHistoryStore?: LivePublishHistory;
  originRegistry?: Pick<OriginRegistryPort, "canonicalOrigin">;
}
export interface FetchLiveUrlDeps {
  /** Fresh workspace-scoped reads, never request Host or a caller-supplied arbitrary URL.
   * Each address includes any recorded base path. */
  listKnownOrigins(): Promise<readonly KnownLiveAddress[]>;
  /** The shared guarded client with redirects disabled and a raw 1 MB ceiling. */
  httpClient: LiveHttpClient;
  /** The host's reserved first path segments (its routing `RESERVED_SEGMENTS`), never fetched live. */
  reservedSegments: ReadonlySet<string>;
  /** The host egress guard's refusal test; a match is projected as a model-visible input error. */
  isEgressRefusal: LiveEgressRefusal;
  /** Optional host instrumentation; receives no body, headers, credentials or query parameters. */
  observeFetch?: (event: { origin: string; status?: number; durationMs: number; outcome: "response" | "refused" | "failed" }) => void;
}
export interface FetchLiveUrlInput extends PageBodyOptions { path: string; origin?: string | undefined }
export type LivePageResult = PublishedPageResult & { url: string; origin: string; redirects: string[]; untrusted: true; location?: string };
const REDIRECTS: ReadonlySet<number> = new Set([301, 302, 303, 307, 308]);
const NO_LIVE_ADDRESS = "fetch_live_url: this site has no known live address yet. Publish it first, or use fetch_published_page to check the local render.";
const DEADLINE_MESSAGE = "fetch_live_url: fetching the live page exceeded 15000ms. Check the hosting service before retrying.";

/** Parses live addresses under the same origin policy used for explicit selection. The caller
 * normalizes saved URLs to origins; embedded credentials never become an allowed origin. */
function liveAddress({ raw }: { raw: string }, _optional = {}): URL {
  let url: URL;
  try { url = new URL(raw); } catch (cause) { throw withPrivateCause({ error: new ToolInputError({ message: "fetch_live_url: a saved live address is invalid. Correct the publishing address and retry." }), cause }); }
  if (url.protocol !== "https:" || url.port !== "" || url.username || url.password) throw new ToolInputError({ message: "fetch_live_url: live origins must use HTTPS on port 443 without credentials." });
  return url;
}

/** Reads connected + keyed peers, full-ledger publish URL projection, and the trusted configured origin. */
export async function listKnownLiveOrigins(deps: LiveOriginSourceDeps & LiveOriginPolicy, _optional = {}): Promise<string[]> {
  const peers = await deps.publishContentPeerRepo?.listByWorkspace({ workspaceId: deps.workspaceId }) ?? [];
  const connected = deps.selectConnectedDestination({ rows: peers });
  const urls = peers.filter(peer => peer.sealed !== null || peer === connected).map(peer => peer.baseUrl);
  const history = deps.publishHistoryStore;
  const workspace = { workspaceId: deps.workspaceId };
  const historyUrls = await (history?.listLiveUrlPublications?.(workspace) ?? history?.listLiveUrls(workspace)) ?? [];
  if (historyUrls.length > 200) throw new ToolInputError({ message: "fetch_live_url: more than 200 distinct live addresses are recorded. Review the publish history before fetching." });
  const recorded = parseLiveAddresses([...urls, ...historyUrls, ...await configuredLiveOrigins(deps)]);
  const latest = latestPublications(recorded);
  return [...new Set(recorded.filter(({ address }) => {
    const winner = latest.get(address.origin);
    return !winner || liveBasePath(winner.address) === liveBasePath(address);
  }).map(({ address }) => address.origin + liveBasePath(address)))].sort();
}

/** Reads only explicitly configured trust evidence; absent verification supplies no address. */
async function configuredLiveOrigins({ originRegistry, workspaceId }: LiveOriginSourceDeps, _options: Record<string, never> = {}): Promise<string[]> {
  if (!originRegistry) return [];
  try {
    const configured = await originRegistry.canonicalOrigin({ workspaceId });
    if (configured.source !== "workspace-setting") return [];
    const base = `${configured.scheme}://${configured.host}`;
    const port = configured.port ? `:${configured.port}` : "";
    return [`${base}${port}`];
  } catch (error) {
    if (!(error instanceof OriginNotVerifiedError)) throw error;
    return [];
  }
}

/** One slash joins the recorded directory and the root-relative page path. */
function liveBasePath(address: URL): string {
  const path = address.pathname;
  let end = path.length;
  while (end > 0 && path[end - 1] === "/") end--;
  return path.slice(0, end);
}

/** Only the origin itself is accepted for explicit selection, never a path/userinfo-bearing URL. */
function selectOrigin({ known, requested }: { known: readonly string[]; requested: string | undefined }, _optional = {}): string {
  const origins = [...new Set(known)].sort();
  if (origins.length === 0) throw new ToolInputError({ message: NO_LIVE_ADDRESS });
  if (requested !== undefined) {
    const explicit = liveAddress({ raw: requested });
    if (explicit.pathname !== "/" || explicit.search || explicit.hash || !origins.includes(explicit.origin)) {
      throw new ToolInputError({ message: `fetch_live_url: origin is not a known live address. Pass one of: ${origins.join(", ")}.` });
    }
    return explicit.origin;
  }
  if (origins.length > 1) throw new ToolInputError({ message: `fetch_live_url: several live origins are known. Pass origin as one of: ${origins.join(", ")}.` });
  return origins[0]!;
}

function parseLiveAddresses(known: readonly KnownLiveAddress[]) {
  return known.map(entry => ({
    address: liveAddress({ raw: typeof entry === "string" ? entry : entry.url }),
    timestamp: typeof entry === "string" ? NaN : Date.parse(entry.publishedAt ?? ""),
  }));
}

function latestPublications(addresses: ReturnType<typeof parseLiveAddresses>) {
  const latest = new Map<string, (typeof addresses)[number]>();
  for (const entry of addresses) {
    const { address, timestamp } = entry;
    if (Number.isFinite(timestamp) && timestamp > (latest.get(address.origin)?.timestamp ?? -Infinity)) {
      latest.set(address.origin, entry);
    }
  }
  return latest;
}

function selectLiveAddress({ known, requested }: { known: readonly KnownLiveAddress[]; requested: string | undefined }): { origin: string; basePath: string } {
  const recorded = parseLiveAddresses(known);
  const addresses = recorded.map(({ address }) => address);
  const origin = selectOrigin({ known: addresses.map((address) => address.origin), requested });
  const latest = latestPublications(recorded).get(origin);
  if (latest) return { origin, basePath: liveBasePath(latest.address) };
  // Origin-only evidence establishes trust without displacing a recorded publish directory.
  const paths = new Set(addresses.filter((address) => address.origin === origin).map(liveBasePath));
  paths.delete("");
  if (paths.size > 1) {
    throw new ToolInputError({ message: "fetch_live_url: several base paths are recorded for this origin. Review the publishing addresses before fetching." });
  }
  const [basePath = ""] = paths;
  return { origin, basePath };
}

/** Reuses the local path boundary while retaining actionable errors at the assistant boundary. */
function resolveLivePath({ path, origin, reservedSegments }: { path: string; origin: string; reservedSegments: ReadonlySet<string> }, _optional = {}): string {
  try { return resolveSitePath({ raw: path, base: origin, reservedSegments }); }
  catch (error) {
    if (error instanceof PublishedPagePathError) {
      const { message } = redactThrownText({ error }, { causes: false });
      throw withPrivateCause({ error: new ToolInputError({ message: `fetch_live_url: ${message ?? 'Invalid live path'}` }), cause: error });
    }
    throw error;
  }
}

/** Check both the requested site path and the actual outgoing path against the same policy. */
function initialLiveUrl({ path, origin, basePath, reservedSegments }: {
  path: string; origin: string; basePath: string; reservedSegments: ReadonlySet<string>;
}): string {
  const pagePath = resolveLivePath({ path, origin, reservedSegments });
  if (!basePath) return origin + pagePath;
  return origin + resolveLivePath({ path: basePath + pagePath, origin, reservedSegments });
}

/** Validates raw and resolved same-origin paths before URL normalization can erase traversal. */
function redirectTarget({ location, current, origin, basePath, reservedSegments }: { location: string; current: string; origin: string; basePath: string; reservedSegments: ReadonlySet<string> }, _optional = {}): string | null {
  let next: URL;
  try { next = new URL(location, current); }
  catch (cause) { throw withPrivateCause({ error: new ToolInputError({ message: "fetch_live_url: the live site returned an invalid redirect address. Check the hosting service before retrying." }), cause }); }
  if (next.origin !== origin) return null;
  if (next.username || next.password) throw new ToolInputError({ message: "fetch_live_url: redirects with embedded credentials are refused." });
  const rawPath = location.replace(/^(?:[a-z][a-z0-9+.-]*:)?\/\/[^/?#]*/i, "").split("#")[0]!; // split always returns a first piece
  resolveLivePath({ path: rawPath.startsWith("/") ? rawPath : "/" + rawPath, origin, reservedSegments });
  resolveLivePath({ path: next.pathname + next.search, origin, reservedSegments });
  if (next.pathname !== basePath && !next.pathname.startsWith(basePath + "/")) return null;
  if (basePath) {
    // The deployment directory is outside the site's route namespace.
    // Skip the separator with the directory and restore it even at the site root.
    const sitePath = "/" + next.pathname.slice(basePath.length + 1);
    resolveLivePath({ path: sitePath + next.search, origin, reservedSegments });
  }
  next.hash = "";
  return next.href;
}

/**
 * GETs this site's own live copy through the existing pinned-public-peer guard. One 15 s deadline
 * covers origin reads, DNS, redirects and body reads. Cross-origin and fourth redirects are results.
 * @returns Visitor response evidence; third-party text is explicitly untrusted, cookie values omitted.
 * @throws ToolInputError for address selection, unsafe input/egress, or timeout.
 */
export async function fetchLiveUrl(
  { deps, input }: { deps: FetchLiveUrlDeps; input: FetchLiveUrlInput },
  _optional = {},
): Promise<LivePageResult> {
  const options = readPageBodyOptions({ input: input as unknown as Record<string, unknown> });
  const deadline = AbortSignal.timeout(15_000);
  return awaitWithDeadline({ work: fetchWithinDeadline({ deps, input, options, deadline }), signal: deadline });
}

/** One bounded operation, including slow repositories and time between redirect hops. */
async function fetchWithinDeadline({ deps, input, options, deadline }: { deps: FetchLiveUrlDeps; input: FetchLiveUrlInput; options: PageBodyOptions; deadline: AbortSignal }, _optional = {}): Promise<LivePageResult> {
  const started = Date.now();
  const { origin, basePath } = selectLiveAddress({ known: await deps.listKnownOrigins(), requested: input.origin });
  const rawReadCap = options.textOnly || options.find !== undefined ? MAX_MAX_BODY_BYTES : options.maxBytes ?? DEFAULT_MAX_BODY_BYTES;
  let url = initialLiveUrl({ path: input.path, origin, basePath, reservedSegments: deps.reservedSegments });
  const redirects: string[] = [];
  for (;;) {
    deadline.throwIfAborted();
    const response = await sendPage({ deps, url, signal: deadline, timeoutMs: Math.max(1, 15_000 - (Date.now() - started)), maxResponseBytes: rawReadCap });
    const headers = pageHeaders(response);
    const location = headers.location;
    if (REDIRECTS.has(response.status) && location && redirects.length < 3) {
      const next = redirectTarget({ location, current: url, origin, basePath, reservedSegments: deps.reservedSegments });
      if (next !== null) { redirects.push(next); url = next; continue; }
    }
    return livePageResult({ response, headers, options, url, origin, redirects });
  }
}

/** Header names are case-insensitive; cookie values are projected separately. */
function pageHeaders({ headers }: HttpResponse, _options: Record<string, never> = {}): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() !== "set-cookie") result[key.toLowerCase()] = value;
  }
  return result;
}

/** Shapes the final hop, retaining both upstream and local truncation evidence. */
function livePageResult({ response, headers, options, url, origin, redirects }: {
  response: HttpResponse; headers: Record<string, string>; options: PageBodyOptions;
  url: string; origin: string; redirects: string[];
}, _options: Record<string, never> = {}): LivePageResult {
  const cookies = new Headers();
  for (const cookie of response.setCookies ?? []) cookies.append("set-cookie", cookie);
  const raw = Buffer.from(response.bodyText).subarray(0, MAX_MAX_BODY_BYTES).toString("utf8");
  const shaped = shapePageBody({ body: raw }, options);
  const location = headers.location;
  return { path: new URL(url).pathname + new URL(url).search, status: response.status, ok: response.status >= 200 && response.status < 300, headers, cookies: toCookieShapes({ headers: cookies }), ...shaped, truncated: shaped.truncated || response.bodyTruncated === true || Buffer.byteLength(response.bodyText) > MAX_MAX_BODY_BYTES, url, origin, redirects, untrusted: true, ...(REDIRECTS.has(response.status) && location ? { location } : {}) };
}

/** Caller-safe egress refusals, following media-import's policy-error projection without leaking IPs. */
async function sendPage({ deps, url, signal, timeoutMs, maxResponseBytes }: { deps: FetchLiveUrlDeps; url: string; signal: AbortSignal; timeoutMs: number; maxResponseBytes: number }, _optional = {}) {
  const started = Date.now();
  try {
    const response = await deps.httpClient.send({ method: "GET", url, headers: {}, timeoutMs, signal, maxResponseBytes });
    observePage(deps, { origin: new URL(url).origin, status: response.status, durationMs: Date.now() - started, outcome: "response" });
    return response;
  } catch (error) {
    observePage(deps, { origin: new URL(url).origin, durationMs: Date.now() - started, outcome: deps.isEgressRefusal(error) ? "refused" : "failed" });
    if (deps.isEgressRefusal(error)) throw withPrivateCause({ error: new ToolInputError({ message: `fetch_live_url: ${error.callerSafeMessage}` }), cause: error });
    if (signal.aborted) throw new ToolInputError({ message: DEADLINE_MESSAGE });
    throw error;
  }
}

/** Bounds the whole operation while releasing its listener on either completion path. */
async function awaitWithDeadline<T>({ work, signal }: { work: Promise<T>; signal: AbortSignal }, _optional = {}): Promise<T> {
  let abort: (() => void) | undefined;
  try {
    return await Promise.race([work, new Promise<never>((_resolve, reject) => {
      abort = () => reject(new ToolInputError({ message: DEADLINE_MESSAGE }));
      signal.addEventListener("abort", abort, { once: true });
      if (signal.aborted) abort();
    })]);
  } finally { if (abort) signal.removeEventListener("abort", abort); }
}

function observePage(deps: FetchLiveUrlDeps, event: Parameters<NonNullable<FetchLiveUrlDeps['observeFetch']>>[0]) {
  /* Page results belong to the transport. */
  settleTracker({ end: () => deps.observeFetch?.(event) });
}
