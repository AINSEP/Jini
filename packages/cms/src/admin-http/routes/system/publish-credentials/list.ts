import type { AdminPublishCredentialSummary } from "@jini-ai/core/contracts/site/api-security-api-types";
import type { ErrorReporter } from "@jini-ai/core/errors/reporter";
import { credentialStoreRefusal, defaultCredentialRows, type CredentialStoreErrorClasses } from '../credential-routes-shared.js';
import { PUBLISH_CREDENTIALS_BASE_PATH } from './shared.js';

interface PublishCredentialSummary extends Readonly<AdminPublishCredentialSummary> {
  readonly publishHosts: string[];
  readonly defaultFor: string[];
  /** Stored vendor group; custom NULL-provider keys use the display host's vendor. */
  readonly vendorId: string;
  /** Last 4 characters of the token field — see `vendor_credential_sets.token_tail`'s own doc. */
  readonly tokenTail: string;
  /** Where the row lives — present only where a project store is attached (local web + desktop):
   *  `"project"` is visible to attached sites only, `"site"` is this site's own (an override). */
  readonly scope?: "site" | "project";
}

/** `GET` the credentials + execution mode, then fire the account-label heal after the response. */
export async function listPublishCredentialsReply({ deps }: { deps: {
  list: () => Promise<PublishCredentialSummary[]>;
  executionMode: () => string;
  json: (body: { credentials: PublishCredentialSummary[]; executionMode: string }) => void;
  triggerAccountLabelHeal: (credentials: readonly PublishCredentialSummary[]) => Promise<void>;
} }, _optional = {}): Promise<void> {
  const credentials = await deps.list();
  deps.json({ credentials, executionMode: deps.executionMode() });
  // Fires AFTER the response is already sent, and only for rows THIS call itself found still
  // `null` — never awaited, never able to change or delay what the caller above just received.
  // `accountLabelHealScheduler.triggerFor` is documented to never throw or reject, even if `heal`
  // misbehaves (`account-label-heal-scheduler.ts`'s own tests cover that directly) — see this
  // file's header for why this is the one new trigger point and why it must stay exactly this
  // narrow.
  void deps.triggerAccountLabelHeal(credentials);
}

export function registerPublishCredentialsListRoute(required: {
  mount(required: { method: "get"; path: string; handle: (facts: {
    foreignWorkspace: () => boolean; principalId: () => string;
    authorize: (params: { principalId: string; permission: string; workspaceId: string; entityType: string }) => Promise<boolean>;
    json: (body: unknown, status: number) => void;
    failure: (error: unknown, options: { operation: string; code: string }) => void;
  }) => Promise<void> }): void;
  workspaceId: string;
  list: Parameters<typeof listPublishCredentialsReply>[0]["deps"]["list"];
  executionMode: () => string;
  triggerAccountLabelHeal: Parameters<typeof listPublishCredentialsReply>[0]["deps"]["triggerAccountLabelHeal"];
  storeErrors: CredentialStoreErrorClasses;
  operation: string;
  reporter?: Pick<ErrorReporter, "record"> | undefined;
}, _optional = {}): void {
  required.mount({ method: "get", path: PUBLISH_CREDENTIALS_BASE_PATH, handle: async facts => {
    if (facts.foreignWorkspace()) return;
    const principalId = facts.principalId();
    const params = { principalId, permission: "system.publish", workspaceId: required.workspaceId, entityType: "site-publish" };
    if (!(await facts.authorize(params))) return;
    try {
      await listPublishCredentialsReply({ deps: {
        list: required.list,
        executionMode: required.executionMode,
        json: body => { facts.json(body, 200); },
        triggerAccountLabelHeal: required.triggerAccountLabelHeal,
      } });
    } catch (err) {
      const refusal = knownPublishCredentialListRefusal({ err, storeErrors: required.storeErrors }, { reporter: required.reporter });
      if (refusal) { facts.json(refusal.body, refusal.status); return; }
      facts.failure(err, { operation: required.operation, code: "INTERNAL_ERROR" });
    }
  } });
}

/** Preserve the publish list refusal API over the common credential error ladder. */
export function knownPublishCredentialListRefusal({ err, storeErrors }: {
  err: unknown; storeErrors: CredentialStoreErrorClasses;
}, optional: { reporter?: Pick<ErrorReporter, "record"> | undefined } = {}) {
  return credentialStoreRefusal({ err, rows: defaultCredentialRows({ deps: { storeErrors } }) }, optional);
}
