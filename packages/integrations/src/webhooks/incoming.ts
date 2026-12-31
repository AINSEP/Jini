import { Webhook, WebhookVerificationError } from "standardwebhooks";
import type { IncomingVerifier } from "@jini-ai/core/primitives/incoming";

export * from "@jini-ai/core/primitives/incoming";

/** Standard Webhooks v1. The library checks signatures over raw bytes and a five-minute clock window. */
export function standardWebhookVerifier({ secret }: { secret: string }): IncomingVerifier<
  { providerEventId: string; payload: unknown }, "rejected"
> {
  const webhook = new Webhook(secret);
  return async ({ rawBody, headers }) => {
    const normalized = Object.fromEntries(Object.entries(headers).map(([key, value]) => [key.toLowerCase(), value]));
    try {
      const payload = webhook.verify(rawBody, normalized);
      return { ok: true, facts: [{ providerEventId: normalized["webhook-id"]!, payload }] };
    } catch (error) {
      if (!(error instanceof WebhookVerificationError || error instanceof SyntaxError)) throw error;
      return { ok: false, response: "rejected" };
    }
  };
}
