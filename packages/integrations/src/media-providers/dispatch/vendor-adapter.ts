/**
 * The generic vendor-adapter dispatch core — the mechanism every registered
 * media vendor's HTTP round trip runs through: validate credentials, build a
 * request, perform exactly one `fetch`, then hand the response to a
 * vendor-supplied parser. This is the piece `archived provenance ledger`'s 2026-07-21
 * dispatch-engine entry flagged as missing ("the actual multi-provider REST
 * dispatch engine and durable task adapter" — each vendor was "essentially
 * its own hand-written function, not a generalized system that can register
 * a new vendor via configuration"): a vendor is now a `VendorAdapter` —
 * (auth-scheme, request-shape, response-parsing/error-mapping)
 * *configuration* passed to `dispatchVendorRequest` via
 * `VendorAdapterRegistry` (see `vendor-registry.ts`) — not a bespoke async
 * function that reimplements fetch/error-handling/byte-extraction inline
 * every time.
 *
 * `parseResponse` is intentionally still a full function, not a further
 * declarative shape — several real vendors need a *second* network call
 * inside their "response parsing" step (SenseAudio's SSRF-guarded asset
 * download, AIHubMix's Gemini-native redirect), which a purely declarative
 * parser DSL can't express without becoming its own bespoke escape hatch
 * anyway. The genericity this module buys is in the *harness* (uniform
 * credential-check -> build -> fetch -> parse flow, pluggable via the
 * registry), not in eliminating vendor-specific wire logic that doesn't
 * actually repeat across vendors. Where response-parsing genuinely IS
 * identical across vendors (MiniMax's and SenseAudio's TTS envelope), see
 * `response-parsers.ts`'s `createHexEnvelopeAudioParser` for the shared,
 * reusable piece.
 */
import { fromThrown, redactSecrets } from '@jini-ai/core/redaction';
import { FETCH_TIMEOUT_MS } from '@jini-ai/core/net';
import { errorMessageOf } from '@jini-ai/core/primitives';
import { MediaProviderError } from './provider-error.js';
import { fetchMediaOutbound, requireMediaGuardedFetch, requireMediaHttpClient } from './outbound.js';
import type { ProviderCredentials, RenderContext, RenderResult, VendorAdapter, VendorCredentialGuard } from './types.js';
export type { VendorRequest, VendorRequestBuilder, VendorResponseParser, VendorCredentialGuard, VendorAdapter } from './types.js';

/**
 * The generic dispatch core: `requireCredential` -> `buildRequest` -> one
 * `fetch` -> `parseResponse`. Every migrated vendor's `render*` export is
 * now a one-line call to this (see `providers/minimax.ts`,
 * `providers/senseaudio.ts`, `providers/fishaudio.ts`, `providers/openai.ts`
 * for real examples). `parseResponse` runs even on a non-2xx response —
 * unlike `fetch` itself, an HTTP error status is not a rejected `Promise`,
 * so mapping a bad status into a thrown `Error` is each adapter's own job,
 * exactly like every hand-written `render*` function already did.
 * The guarded outbound client vets and pins the peer and refuses all redirects.
 * @complexity O(b) plus one network round trip, for b bounded request/response bytes.
 */
export async function dispatchVendorRequest<Meta = undefined>({ adapter, ctx, credentials }: { adapter: VendorAdapter<Meta>; ctx: RenderContext; credentials: ProviderCredentials }
): Promise<RenderResult> {
  adapter.requireCredential?.({ credentials: credentials });
  const request = adapter.buildRequest({ ctx: ctx, credentials: credentials });
  // Backstop, not an override: as of 2026-08-16 only 2 of 13 registered vendors
  // (providers/openai.ts, providers/openrouter.ts) set their own `request.init.signal`; the other
  // 11 set none at all (Finding 2 of the 2026-08-16 failure-mode audit — a stalled vendor endpoint
  // hung this call forever, nothing to alert on). The guarded client combines any signal a vendor
  // DOES already set with this one via `AbortSignal.any`, so a more specific per-vendor timeout
  // still applies unchanged; `GENERATE` (10min) matches what those two vendors already picked
  // deliberately for the same reason — media generation genuinely finishes on that order, not in
  // seconds, so anything shorter would abort a legitimately still-generating request.
  const resp = await fetchMediaOutbound({ url: request.url, timeoutMs: FETCH_TIMEOUT_MS.GENERATE, httpClient: requireMediaHttpClient(ctx), guardedFetch: requireMediaGuardedFetch(ctx) }, { ...ctx, init: request.init,
    ...(request.multipart === undefined ? {} : { multipart: request.multipart }),
    ...(request.maxResponseBytes === undefined ? {} : { maxResponseBytes: request.maxResponseBytes }),
  }).catch((cause: unknown) => { throw adapter.transportError?.(cause, ctx) ?? cause; });
  try {
    return await adapter.parseResponse({ resp, ctx, request });
  } catch (error) {
    // The adapter can recognize its vendor envelope. Only dispatch knows the exact credential.
    const options = { exactSecrets: [credentials.apiKey] };
    const failure = fromThrown({ error }, options);
    const message = fromThrown({ error: error instanceof Error ? errorMessageOf({ error }) : error }, options).vendorMessage;
    // A paid job can remain active after failure. Keep its typed handle without exposing credentials.
    const jobId = error instanceof MediaProviderError && error.jobId !== undefined
      ? redactSecrets({ input: error.jobId }, options) : undefined;
    throw Object.assign(new Error(message ?? failure.code), { code: failure.code, failure }, jobId === undefined ? {} : { jobId });
  }
}

/**
 * Reference `requireCredential` guard: throws `message` when
 * `credentials.apiKey` is unset. Covers every ported vendor's own
 * "no credential" check — each currently hand-writes the identical
 * `if (!credentials.apiKey) throw new Error(...)` line with only the
 * message text differing.
 */
export function requireApiKey({ message }: { message: string }): VendorCredentialGuard {
  return ({ credentials }: { credentials: ProviderCredentials }) => {
    if (!credentials.apiKey) {
      throw new Error(message);
    }
  };
}
