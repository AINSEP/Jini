import { assertSafePublicUrl } from "@jini-ai/platform/asset-cache";
import { createHttpClient, createNodeGuardedHttpPorts, EgressRefusedError, guardedFetch } from "@jini-ai/platform/http/guarded";

/** Why a notification was not delivered. `message` never carries the webhook URL, which is a credential. */
export class TextNotificationError extends Error {
  readonly code: "invalid-url" | "unsupported-destination" | "unsupported-url-options" | "address-refused" | "request-failed" | "http-status";
  constructor(code: TextNotificationError["code"], message: string) {
    super(message);
    this.name = "TextNotificationError";
    this.code = code;
  }
}

const destinations: ReadonlyMap<string, { readonly path: RegExp; readonly field: string }> = new Map([
  ["hooks.slack.com", { path: /^\/services\/[\w-]+\/[\w-]+\/[\w-]+$/, field: "text" }],
  ["discord.com", { path: /^\/api\/webhooks\/\d+\/[\w-]+$/, field: "content" }],
]);

interface Destination { readonly url: URL; readonly field: string; readonly generic: boolean }

function parseUrl(value: string): URL {
  try {
    return new URL(value);
  } catch {
    // Webhook URLs contain credentials. Never include the supplied URL in errors.
    throw new TextNotificationError("invalid-url", "Invalid notification webhook URL");
  }
}

/** Any other public https link, only when the host opted in. A query string is allowed: many
 * receivers carry their token there. */
function parseGenericDestination(url: URL): Destination {
  if (url.protocol !== "https:") {
    throw new TextNotificationError("unsupported-destination", "Unsupported notification webhook destination: the link must use https");
  }
  if (url.username || url.password || url.hash) {
    throw new TextNotificationError("unsupported-url-options", "Unsupported notification webhook URL options");
  }
  try {
    assertSafePublicUrl(url.href);
  } catch {
    throw new TextNotificationError("address-refused", "Notification webhook address is not a public host");
  }
  return { url, field: "text", generic: true };
}

function parseDestination(value: string, allowAnyHttps: boolean): Destination {
  const url = parseUrl(value);
  const destination = destinations.get(url.hostname);
  // A known provider keeps its strict rules even when other links are allowed.
  if (!destination && allowAnyHttps) return parseGenericDestination(url);
  // Validate the full destination so credentials are sent only to webhook routes.
  if (!destination || url.origin !== `https://${url.hostname}` || !destination.path.test(url.pathname)) {
    throw new TextNotificationError("unsupported-destination", "Unsupported notification webhook destination");
  }
  // URL credentials and query parameters can change how a provider handles delivery.
  if (url.username || url.password || url.search || url.hash) {
    throw new TextNotificationError("unsupported-url-options", "Unsupported notification webhook URL options");
  }
  return { url, field: destination.field, generic: false };
}

const TIMEOUT_MS = 10_000;
const MAX_RESPONSE_BYTES = 1_000_000;

/** A host-chosen link can name anything, so the default transport for it resolves the name, refuses
 * non-public addresses and connects only to the checked one. */
const guardedPost = (async (input: URL, init: RequestInit) => {
  const client = createHttpClient({
    ...createNodeGuardedHttpPorts({}),
    userAgent: "jini-webhook",
    policy: {
      allowedSchemes: ["https"], denyPrivateAddresses: true, devHostAllowlist: [], maxRedirects: 0,
      connectTimeoutMs: TIMEOUT_MS, maxResponseBytes: MAX_RESPONSE_BYTES, maxDecompressedBytes: MAX_RESPONSE_BYTES,
    },
  });
  return guardedFetch({ client, url: input.href, timeoutMs: TIMEOUT_MS }, {
    method: "POST",
    headers: init.headers as Record<string, string>,
    body: init.body as string,
    redirect: "error",
    totalDeadlineMs: TIMEOUT_MS,
    ...(init.signal ? { signal: init.signal } : {}),
  });
}) as typeof globalThis.fetch;

function requestError(error: unknown): TextNotificationError {
  // `callerSafeMessage` names at most the host, never the path or query that hold the secret.
  if (error instanceof EgressRefusedError) {
    return new TextNotificationError("address-refused", `Notification webhook was refused: ${error.callerSafeMessage}`);
  }
  // Transport errors can expose the URL and its secret.
  return new TextNotificationError("request-failed", "Notification webhook request failed");
}

/**
 * Post plain message text using a supported incoming webhook's JSON format.
 *
 * Slack and Discord links are accepted by default. With `allowAnyHttps`, any other public https link
 * receives `{ "text": ... }`; a supplied `fetch` must then enforce its own egress rules.
 */
export async function sendTextNotification(
  { url, text }: { url: string; text: string },
  options: { fetch?: typeof globalThis.fetch; signal?: AbortSignal; allowAnyHttps?: boolean } = {},
): Promise<void> {
  const destination = parseDestination(url, options.allowAnyHttps === true);
  const post = options.fetch ?? (destination.generic ? guardedPost : globalThis.fetch);
  let response: Response;
  try {
    response = await post(destination.url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ [destination.field]: text }),
      // Never forward the body to a redirect destination.
      redirect: "error",
      signal: options.signal ?? AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (error) {
    throw requestError(error);
  }
  await response.body?.cancel();
  // Providers use status codes to signal rejection, including rate limits.
  if (!response.ok) throw new TextNotificationError("http-status", `Notification webhook returned HTTP ${response.status}`);
}
