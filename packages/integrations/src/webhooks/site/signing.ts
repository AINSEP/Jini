// Signing, replay-window and rotation rationale: ../signing.ts.
/** Bind the host signature header's t/v1 vocabulary and host clock to canonical HMAC signing/verification.
 * The worker must send the exact signed bytes. Fixed secret maps are dev/test fixtures;
 * production signing derives bytes through KeyringPort instead of persisting signing secrets.
 */
import {
  verifySignature as verifyWebhookSignature,
  createFixedSecretSigner as createWebhookFixedSigner,
  type VerifySignatureInput as JiniVerifySignatureInput,
  type WebhookSigner,
} from "../index.js";

export type { WebhookSigner } from "../index.js";

export const SIGNATURE_VOCABULARY = { timestampField: "t", signatureField: "v1" } as const;
export type VerifySignatureInput = Omit<JiniVerifySignatureInput, "vocabulary" | "nowSeconds">;

/** Keep the receiver's host vocabulary and current replay-window clock.
 * @complexity O(raw body bytes + signature entries).
 */
export function verifySignature(input: VerifySignatureInput, _optional: Record<string, never> = {}): boolean {
  return verifyWebhookSignature({ ...input, vocabulary: SIGNATURE_VOCABULARY, nowSeconds: Math.floor(Date.now() / 1000) });
}

/** Fixed-map host signer supplies protocol policy; production uses a keyring-backed signer. */
export function createFixedSecretSigner({ secrets }: { secrets: ReadonlyMap<string, Buffer> }, _optional: Record<string, never> = {}): WebhookSigner {
  return createWebhookFixedSigner({ secrets, vocabulary: SIGNATURE_VOCABULARY });
}
