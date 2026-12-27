import type { DnsLookupFn, PinnedFetchInit, DnsLookupAddress } from '@jini-ai/core/contracts/agents';
import type { DecodedSseFrame } from '@jini-ai/core/primitives';

export type NativeModelProtocol = 'anthropic' | 'openai' | 'google';

export interface ModelPricing {
  /** Exact decimal USD per million tokens, for example '2.50'. Omit unsupported rates. */
  readonly inputUsdPerMTok?: string;
  readonly outputUsdPerMTok?: string;
  readonly cachedInputUsdPerMTok?: string;
  readonly cacheWriteUsdPerMTok?: Readonly<Partial<Record<'5m' | '1h', string>>>;
}

export interface ModelBinding {
  /** Stable identity of this grant, not its bearer token or any secret material. */
  readonly grantId: string;
  readonly scope: string;
  readonly providerId: string;
  readonly protocol: NativeModelProtocol;
  readonly model: string;
  readonly origin: string;
  /** Optional endpoint declared by the authorizing host for this call. Must share the admitted origin. */
  readonly endpoint?: string;
  /** Require complete input and output usage before releasing the native terminal frames. */
  readonly requireUsageEvidence?: boolean;
  readonly maxOutputTokens: number;
  /** Absolute Unix time in milliseconds. */
  readonly expiresAt: number;
  readonly pricing: ModelPricing | null;
}

export interface BrokerRoute {
  readonly providerId: string;
  /** Percent-encoded native suffix, with no mount prefix or query. */
  readonly suffix: string;
}

export interface BrokerRequest {
  readonly request: Request;
  readonly route: BrokerRoute;
}

type LedgerIdentity = Pick<ModelBinding, 'scope' | 'grantId' | 'providerId' | 'protocol' | 'model'> & {
  readonly requestId: string;
  readonly at: number;
};

export interface TokenEvidence {
  /** Input includes cache reads and writes. Output includes reasoning. A null is missing evidence. */
  readonly inputTokens: number | null;
  readonly outputTokens: number | null;
  /** Provider-reported total. Null means unreported; older ledger records may omit it. */
  readonly totalTokens?: number | null;
  readonly cachedReadTokens: number;
  readonly cacheWrite5mTokens: number;
  readonly cacheWrite1hTokens: number;
  readonly unpriceable: boolean;
}

export type ModelLedgerRow =
  | (LedgerIdentity & { readonly kind: 'intent'; readonly pricing: ModelPricing | null })
  | (LedgerIdentity & { readonly kind: 'completion'; readonly usage: TokenEvidence; readonly costUsdMicros: string | null });

export interface ModelBrokerPorts {
  /** Called repeatedly for the same request. Check live authorization and never consume the body. */
  authorize(input: BrokerRequest & { readonly signal: AbortSignal }): Promise<ModelBinding | null>;
  resolveKey(input: { readonly binding: ModelBinding; readonly signal: AbortSignal }): Promise<string | null>;
  ledger: {
    /**
     * Atomically admit/write on (scope, requestId, kind). Resolve only after durable commit.
     * Return 'duplicate' on a uniqueness conflict, or throw on refusal. Never auto-retry.
     */
    append(input: { readonly row: ModelLedgerRow; readonly signal: AbortSignal }): Promise<'appended' | 'duplicate'>;
  };
}

export interface ProviderObservation {
  /** Start holding back output when the native finish signal appears. */
  readonly finishing: boolean;
  /** The native terminal sequence is complete; a clean EOF is still required. */
  readonly ended: boolean;
  readonly usage: TokenEvidence;
}

export interface ProviderWire {
  readonly nativeSuffix: string;
  readonly credentialHeader: string;
  validate(input: { readonly body: unknown; readonly binding: ModelBinding }): boolean;
  outbound(input: { readonly binding: ModelBinding; readonly apiKey: string }): {
    readonly url: string;
    readonly headers: Readonly<Record<string, string>>;
  };
  observe(): (frame: DecodedSseFrame) => ProviderObservation;
}

export interface BrokerUpstream {
  readonly ok: boolean;
  readonly status: number;
  readonly body: AsyncIterable<Uint8Array> | null;
  readonly contentType: string | undefined;
}

export type BrokerTransport = (input: {
  readonly url: string;
  readonly init: PinnedFetchInit;
  readonly pinnedAddress: DnsLookupAddress | undefined;
}) => Promise<BrokerUpstream>;

export interface BrokerLimits {
  readonly maxRequestBytes: number;
  readonly maxFrameChars: number;
  readonly maxStreamBytes: number;
  readonly deadlineMs: number;
  readonly idleTimeoutMs: number;
  readonly revocationCheckMs: number;
}

export interface BrokerOptions extends Partial<BrokerLimits> {
  readonly now?: () => number;
  readonly newRequestId?: () => string;
  readonly lookup?: DnsLookupFn;
  /** Test seam only. Production uses the DNS-pinned TLS transport. */
  readonly transport?: BrokerTransport;
}
