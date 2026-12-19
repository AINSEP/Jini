import { fromThrown, failureReason } from "@jini-ai/core/redaction";
import type { ProviderResult } from "@jini-ai/core/provider-registry";
import { credentialSecrets, safeMailProviderText } from "./provider-error.js";
import type { MailAdapterCredential } from "@jini-ai/core/contracts/mail";
import type { MailProviderCallContext, MailProviderModule } from "./provider.js";

import type { HttpClientPort } from "@jini-ai/core/primitives";
import type { SenderDomainVerification, SenderDomainVerificationPort } from "@jini-ai/core/contracts/mail";
import { isDomainReadPermissionRefused, readMailDomain, type MailDomainReadCredentialPort } from "./domain-read.js";

/**
 * @file The sender domain's state at the active transactional provider (its own `domainStatus`),
 * for callers that need the provider verdict. Kept apart from the DNS
 * check on purpose: a provider can report `pending` after every record resolves, and DNS can match
 * while the provider was never asked. Each reason the provider cannot be asked is named apart, so
 * "DNS verification unavailable for this provider" is a state of its own, not a failure.
 */
export interface SenderDomainVerificationDeps {
  workspaceId: string;
  /** The host's guarded outbound-HTTP seam, handed through to the provider. */
  httpClient: HttpClientPort;
  /** The installed providers, read fresh (host catalog). */
  findProvider: (required: { id: string }) => Promise<MailProviderModule | undefined>;
  /** The provider's saved key, or `null` when none is saved (host credential resolver). */
  resolveCredential: (required: { id: string }) => Promise<MailAdapterCredential | null>;
  resolveDomainReadCredential?: MailDomainReadCredentialPort;
  /** The configured transactional lane. */
  readProviderId: () => Promise<string | null>;
  /** The configured sender address. */
  readSenderEmail: () => Promise<string | undefined>;
}

/** The configured sender's domain, lower-cased; undefined when unset or unreadable.
 * @complexity O(n) time and space in the sender address length; one settings read. */
async function senderDomain(deps: SenderDomainVerificationDeps): Promise<string | undefined> {
  const email = await deps.readSenderEmail();
  return email?.split("@")[1]?.trim().toLowerCase() || undefined;
}

function unavailable(error: unknown, providerId: string | null, domain?: string, exactSecrets: string[] = []): SenderDomainVerification {
  const failure = fromThrown({ error }, { code: "DOMAIN_CHECK_FAILED", exactSecrets });
  return { state: "unknown", providerId, ...(domain && { domain }), failure,
    reason: safeMailProviderText({ text: failureReason({ failure }) }, { secrets: exactSecrets }) };
}

/** Read domain status, trying the plugin's account on permission refusal; failures stay `unknown`.
 * @complexity At most two provider reads and two key lookups; diagnostic output is capped at 1000 characters. */
async function askProvider(required: { deps: SenderDomainVerificationDeps; provider: MailProviderModule; providerId: string; domain: string }): Promise<SenderDomainVerification> {
  const { deps, provider, providerId, domain } = required;
  const credential = await deps.resolveCredential({ id: providerId });
  if (!credential) return { state: "unknown", domain, providerId, reason: "the provider's key is not saved" };
  // Same call context `resolve-mailer.ts` builds for a provider call: this workspace, live, its key.
  const ctx: MailProviderCallContext = { workspaceId: deps.workspaceId, mode: "live", credential, httpClient: deps.httpClient };
  const secrets = credentialSecrets({ credential });
  try {
    const result = await readMailDomain({ ctx, providerId, read: context => {
      secrets.push(...credentialSecrets({ credential: context.credential }));
      return provider.domainStatus!(context, { domain });
    }, ...(deps.resolveDomainReadCredential ? { resolveDomainReadCredential: deps.resolveDomainReadCredential } : {}) }, { surfaceLookupFailure: true });
    if (result.status === "ok") return { state: result.value.state, domain, providerId };
    const reason = providerReadFailureReason({ result, secrets });
    const { code, message } = result.error;
    const failure = fromThrown({ error: { code, message: safeMailProviderText({ text: message }, { secrets }) } }, { exactSecrets: secrets });
    return { state: "unknown", domain, providerId, reason, failure };
  } catch (error) {
    return unavailable(error, providerId, domain, secrets);
  }
}

/** A refusal both keys hit is named plainly; any other provider answer keeps its code+message,
 * secret-redacted (the sending key's exact values plus Jini's patterns) and capped.
 * @complexity O(n) diagnostic text plus credential values; output is capped at 1000 characters.
 */
function providerReadFailureReason(required: { result: Exclude<ProviderResult<unknown>, { status: "ok" }>; secrets: string[] }): string {
  const { result, secrets } = required;
  if (isDomainReadPermissionRefused({ result })) return "the sending key can't check domains, and no connected account could check it either";
  return safeMailProviderText({ text: `${result.error.code}: ${result.error.message}` }, { secrets });
}

/** Resolve the configured sender against its provider, independently of DNS answers.
 * Settings start together; catalog and credential reads follow in their original await order.
 * @complexity Two settings reads, one catalog lookup and at most two provider reads; O(1) space.
 */
async function checkSenderDomain(deps: SenderDomainVerificationDeps): Promise<SenderDomainVerification> {
  const [setting, sender] = await Promise.allSettled([deps.readProviderId(), senderDomain(deps)]);
  const providerId = setting.status === "fulfilled" ? setting.value : null;
  if (sender.status === "rejected") return unavailable(sender.reason, providerId);
  const domain = sender.value;
  if (setting.status === "rejected") return unavailable(setting.reason, null, domain);
  if (!domain) return { state: "no_sender", providerId };
  if (providerId === null) return { state: "no_provider", domain, providerId };
  try {
    const provider = await deps.findProvider({ id: providerId });
    if (!provider) return { state: "no_provider", domain, providerId };
    if (!provider.domainStatus) return { state: "unsupported", domain, providerId };
    return await askProvider({ deps, provider, providerId, domain });
  } catch (error) {
    return unavailable(error, providerId, domain);
  }
}

/**
 * Build the never-throwing provider-verdict port. Lookup failures become explicit verdicts;
 * the deadline covers the whole check and clears its timer without cancelling provider work.
 * @complexity Per call: two settings reads, one catalog load, at most two key lookups and two provider calls; O(1) space.
 * @example createSenderDomainVerification(deps)()
 */
export function createSenderDomainVerification(required: SenderDomainVerificationDeps, options: { timeoutMs?: number } = {}): SenderDomainVerificationPort {
  return async () => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<SenderDomainVerification>(resolve => {
      timer = setTimeout(() => resolve({ state: "unknown", providerId: null, reason: "provider_domain_check_timed_out" }), options.timeoutMs ?? 5_000);
    });
    try { return await Promise.race([checkSenderDomain(required), timeout]); } catch (error) { return unavailable(error, null); } finally { clearTimeout(timer); }
  };
}
