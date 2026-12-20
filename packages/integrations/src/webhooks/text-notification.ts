const destinations: ReadonlyMap<string, { readonly path: RegExp; readonly field: string }> = new Map([
  ["hooks.slack.com", { path: /^\/services\/[\w-]+\/[\w-]+\/[\w-]+$/, field: "text" }],
  ["discord.com", { path: /^\/api\/webhooks\/\d+\/[\w-]+$/, field: "content" }],
]);

function parseDestination(value: string) {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    // Webhook URLs contain credentials. Never include the supplied URL in errors.
    throw new Error("Invalid notification webhook URL");
  }

  const destination = destinations.get(url.hostname);
  // Validate the full destination so credentials are sent only to webhook routes.
  if (!destination || url.origin !== `https://${url.hostname}` || !destination.path.test(url.pathname)) {
    throw new Error("Unsupported notification webhook destination");
  }
  // URL credentials and query parameters can change how a provider handles delivery.
  if (url.username || url.password || url.search || url.hash) {
    throw new Error("Unsupported notification webhook URL options");
  }
  return { url, field: destination.field };
}

/** Post plain message text using a supported incoming webhook's JSON format. */
export async function sendTextNotification(
  { url, text }: { url: string; text: string },
  options: { fetch?: typeof globalThis.fetch; signal?: AbortSignal } = {},
): Promise<void> {
  const destination = parseDestination(url);
  const post = options.fetch ?? globalThis.fetch;
  let response: Response;
  try {
    response = await post(destination.url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ [destination.field]: text }),
      // Never forward the body to a redirect destination.
      redirect: "error",
      signal: options.signal ?? AbortSignal.timeout(10_000),
    });
  } catch {
    // Transport errors can expose the URL and its secret.
    throw new Error("Notification webhook request failed");
  }
  await response.body?.cancel();
  // Providers use status codes to signal rejection, including rate limits.
  if (!response.ok) throw new Error(`Notification webhook returned HTTP ${response.status}`);
}
