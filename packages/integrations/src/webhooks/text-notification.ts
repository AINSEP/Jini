import { isDeployedApiHostname } from "@jini-ai/core/net";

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

interface Destination { readonly url: URL; readonly field: string }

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
  if (!isDeployedApiHostname({ hostname: url.hostname })) {
    throw new TextNotificationError("address-refused", "Notification webhook address is not a public host");
  }
  return { url, field: "text" };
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
  return { url, field: destination.field };
}

const TIMEOUT_MS = 10_000;

/** What a guarded transport says when it refuses an address, such as the platform package's `EgressRefusedError`. */
function refusalMessage(error: unknown): string | undefined {
  const message = error instanceof Error ? (error as { callerSafeMessage?: unknown }).callerSafeMessage : undefined;
  return typeof message === "string" ? message : undefined;
}

function requestError(error: unknown): TextNotificationError {
  // `callerSafeMessage` names at most the host, never the path or query that hold the secret.
  const refusal = refusalMessage(error);
  if (refusal !== undefined) return new TextNotificationError("address-refused", `Notification webhook was refused: ${refusal}`);
  // Transport errors can expose the URL and its secret.
  return new TextNotificationError("request-failed", "Notification webhook request failed");
}

/**
 * A host-chosen link can name anything, so `allowAnyHttps` needs a `fetch` that resolves the name,
 * refuses non-public addresses and connects only to the checked one.
 */
export type TextNotificationOptions = { signal?: AbortSignal } & (
  | { allowAnyHttps?: false; fetch?: typeof globalThis.fetch }
  | { allowAnyHttps: true; fetch: typeof globalThis.fetch }
);

/**
 * Post plain message text using a supported incoming webhook's JSON format.
 *
 * Slack and Discord links are accepted by default. With `allowAnyHttps`, any other public https link
 * receives `{ "text": ... }` through the supplied `fetch`, which must enforce the host's egress rules.
 * @throws TypeError when `allowAnyHttps` comes without a `fetch`.
 */
export async function sendTextNotification(
  { url, text }: { url: string; text: string },
  options: TextNotificationOptions = {},
): Promise<void> {
  // The plain global fetch would let a chosen name reach a private address.
  if (options.allowAnyHttps && !options.fetch) throw new TypeError("sendTextNotification: allowAnyHttps needs a fetch that refuses private addresses");
  const destination = parseDestination(url, options.allowAnyHttps === true);
  const post = options.fetch ?? globalThis.fetch;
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
