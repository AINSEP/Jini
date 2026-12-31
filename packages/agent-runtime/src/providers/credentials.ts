/**
 * @file Resolve the provider credential for one bring-your-own-key turn. A credential supplied on the
 * request wins when it is complete (someone trying a key they have not saved yet: no store read);
 * otherwise the host's stored credential for that `(workspaceId, principalId)` is used. Absence is a
 * value (`null`), never a throw, so a caller treats a missing or invalid credential as an ordinary
 * client error branch.
 */
import type { ProviderEndpoint, ProviderProtocol } from './provider-tool-policy.js';

export interface ResolvedProviderCredential<P extends ProviderEndpoint = ProviderProtocol> {
  readonly protocol: P;
  readonly apiKey: string;
  readonly baseUrl?: string;
  readonly model: string;
  readonly maxTokens?: number;
}

/** What a client sends on one request. Every field may be omitted or empty: that is exactly the signal
 *  `createStoredExecutionCredentialPort` reads as "fall back to the stored credential". */
export interface RequestSuppliedProviderConfig {
  readonly protocol?: unknown;
  readonly apiKey?: unknown;
  readonly baseUrl?: unknown;
  readonly model?: unknown;
  readonly maxTokens?: unknown;
}

/** A host's stored credential row, already decrypted. `protocol` is unvalidated text. */
export interface StoredProviderCredential {
  readonly protocol: string;
  readonly apiKey: string;
  readonly model: string | null;
  readonly baseUrl: string | null;
  readonly maxTokens: number | null;
}

export interface ExecutionCredentialPort<P extends ProviderEndpoint = ProviderProtocol> {
  /** `null` for "no usable credential". Identity-scoped and async because a stored backing reads a
   *  `(workspace, principal)` row and decrypts it; the request-only port ignores the identity fields. */
  resolve(input: { requestBody: RequestSuppliedProviderConfig; workspaceId: string; principalId: string }): Promise<ResolvedProviderCredential<P> | null>;
}

type StoredReader = { readStored: (required: { workspaceId: string; principalId: string }) => Promise<StoredProviderCredential | null> };

const VALID_PROTOCOLS: ReadonlySet<string> = new Set(['anthropic', 'openai', 'openai-responses', 'azure', 'google']);

/** `requestBody.protocol`'s own field parse, split out of `parseRequestSuppliedCredential` to keep its
 *  complexity under the ceiling; behaviour is unchanged. */
function parseProtocol({ value }: { value: unknown }, includeResponses: boolean): ProviderEndpoint | null {
  if (value === "openai-responses" && !includeResponses) return null;
  return typeof value === 'string' && VALID_PROTOCOLS.has(value) ? (value as ProviderEndpoint) : null;
}

/** A required, non-blank string field (`apiKey`/`model`). */
function parseRequiredString({ value }: { value: unknown }, _options = {}): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value : null;
}

/** `requestBody.maxTokens`'s own field parse: a positive number or nothing. */
function parseMaxTokens({ value }: { value: unknown }, _options = {}): number | undefined {
  return typeof value === 'number' && value > 0 ? value : undefined;
}

/** Pure parse of a client-supplied config: no I/O, `null` when any required field is missing or invalid. */
function parseRequestSuppliedCredential(requestBody: RequestSuppliedProviderConfig, includeResponses: boolean): ResolvedProviderCredential<ProviderEndpoint> | null {
  const protocol = parseProtocol({ value: requestBody.protocol }, includeResponses);
  if (!protocol) return null;
  const apiKey = parseRequiredString({ value: requestBody.apiKey });
  if (!apiKey) return null;
  const model = parseRequiredString({ value: requestBody.model });
  if (!model) return null;
  const baseUrl = parseRequiredString({ value: requestBody.baseUrl }) ?? undefined;
  const maxTokens = parseMaxTokens({ value: requestBody.maxTokens });
  return {
    protocol,
    apiKey,
    model,
    ...(baseUrl ? { baseUrl } : {}),
    ...(maxTokens !== undefined ? { maxTokens } : {}),
  };
}

/**
 * Trusts ONLY the credential sent on this one request: never reads a store, never writes anything.
 * @complexity O(1).
 */
export function createRequestSuppliedExecutionCredentialPort(options: { includeResponses: true }): ExecutionCredentialPort<ProviderEndpoint>;
export function createRequestSuppliedExecutionCredentialPort(options?: {}): ExecutionCredentialPort;
export function createRequestSuppliedExecutionCredentialPort(options: { includeResponses?: boolean } = {}): ExecutionCredentialPort<ProviderEndpoint> {
  return {
    async resolve({ requestBody }) {
      return parseRequestSuppliedCredential(requestBody, options.includeResponses === true);
    },
  };
}

/**
 * Request-supplied credential first; otherwise the host's stored row. A stored row whose protocol this
 * package cannot dispatch, or with no model set (turns always need a model), is unusable.
 * `readStored` must not throw for an undecryptable row: it returns `null`.
 * @complexity O(1): at most one `readStored` call, only when the request supplied nothing usable.
 */
export function createStoredExecutionCredentialPort(required: StoredReader, options: { includeResponses: true }): ExecutionCredentialPort<ProviderEndpoint>;
export function createStoredExecutionCredentialPort(required: StoredReader, options?: {}): ExecutionCredentialPort;
export function createStoredExecutionCredentialPort(
  { readStored }: StoredReader, options: { includeResponses?: boolean } = {},
): ExecutionCredentialPort<ProviderEndpoint> {
  return {
    async resolve({ requestBody, workspaceId, principalId }) {
      const requestSupplied = parseRequestSuppliedCredential(requestBody, options.includeResponses === true);
      if (requestSupplied) return requestSupplied;

      const stored = await readStored({ workspaceId, principalId });
      if (!stored) return null;
      const protocol = parseProtocol({ value: stored.protocol }, options.includeResponses === true);
      if (!protocol) return null;
      if (!stored.model || stored.model.trim().length === 0) return null;
      return {
        protocol,
        apiKey: stored.apiKey,
        model: stored.model,
        ...(stored.baseUrl ? { baseUrl: stored.baseUrl } : {}),
        ...(stored.maxTokens !== null ? { maxTokens: stored.maxTokens } : {}),
      };
    },
  };
}
