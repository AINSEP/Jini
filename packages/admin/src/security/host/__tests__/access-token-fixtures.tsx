import { renderHook, waitFor } from "../../../__tests__/fetch-query-support.js";
import { expect, vi } from "vitest";
import { useFetchQuery } from "@jini-ai/ui/fetch-query";
import { useSettlementGeneration } from "@jini-ai/ui/panel-kit";
import type { AdminHttpError } from "@jini-ai/core/admin-runtime";

import { localizePublishTargets, localizeSourceControlProviders } from "../../../shell/lib/descriptor-i18n.js";
import type { AdminCustomCredentialSummary, AdminPublishCredentialSummary } from "../../api/security-api.types.js";
import type { AdminSourceControlCredentialSummary } from "../../../source-control/api/source-control-api.types.js";
import type { AccessTokenRow } from "../../access-token-rows.js";
import { useAccessTokens, type AccessTokensArgs } from "../hooks/use-access-tokens.hooks.js";

const publishCredential = (over: Partial<AdminPublishCredentialSummary> = {}): AdminPublishCredentialSummary => ({
  credentialType: "vendor", configured: true, accountLabel: null, id: "pub-1", providerId: "host", label: "Main host key",
  isDefault: true, maskedToken: "tail", updatedAt: "2026-01-01", createdAt: "2026-01-01", worksFor: ["host"], ...over,
} as AdminPublishCredentialSummary);

const customCredential = (over: Partial<AdminCustomCredentialSummary> = {}): AdminCustomCredentialSummary => ({
  credentialType: "custom", configured: true, id: "cus-1", label: "Example API", category: "general", baseUrl: "https://api.example.test",
  additionalHosts: [], worksFor: [], createdAt: "2026-01-01", updatedAt: "2026-01-01", scope: "site", usedBy: ["a"], usedByThisSite: true, ...over,
} as AdminCustomCredentialSummary);

const sourceCredential = (over: Partial<AdminSourceControlCredentialSummary> = {}): AdminSourceControlCredentialSummary => ({
  configured: true, id: "src-1", providerId: "source", label: "Source key", isDefault: true, maskedToken: "tail",
  updatedAt: "2026-01-01", createdAt: "2026-01-01", ...over,
} as AdminSourceControlCredentialSummary);

const categories = [{ id: "all" as const, label: "All" }, { id: "hosting" as const, label: "Hosting" }];
const providerCopy = { categories: [], publishPurposeLabel: "Hosting", sourceControlPurposeLabel: "Source control", customScopeGuidanceKey: "", customCredentialSubtitleKey: "Custom" };

function setup(options: { projectKeysAvailable?: boolean; custom?: AdminCustomCredentialSummary[]; publish?: AdminPublishCredentialSummary[]; source?: AdminSourceControlCredentialSummary[]; onRefresh?: { current: (() => void) | null }; failingList?: "publish" | "custom" | "sourceControl"; pendingSourceProviders?: Promise<Array<{ id: string; label: string }>>; pendingPublishCredentials?: ReturnType<AccessTokensArgs["port"]["publish"]["list"]>; useFetchQuery?: AccessTokensArgs["hooks"]["useFetchQuery"] } = {}) {
  const port: AccessTokensArgs["port"] = {
    publish: {
      list: vi.fn(async () => ({ credentials: options.publish ?? [publishCredential()], executionMode: "hosted-api-only" as const })),
      create: vi.fn(async (input) => publishCredential({ id: "pub-2", label: input.label, isDefault: false, worksFor: input.worksFor ?? [] })),
      update: vi.fn(async ({ id, input }) => publishCredential({ id, label: input.label ?? "Main host key", worksFor: input.worksFor ?? ["host"] })),
      remove: vi.fn(),
    },
    sourceControl: {
      list: vi.fn(async () => ({ credentials: options.source ?? [] })),
      create: vi.fn(async (input) => sourceCredential({ id: "src-2", label: input.label })),
      update: vi.fn(async ({ id }) => sourceCredential({ id })),
      remove: vi.fn(),
    },
    custom: {
      list: vi.fn(async () => ({ credentials: options.custom ?? [customCredential()], ...(options.projectKeysAvailable ? { projectKeysAvailable: true } : {}) })),
      create: vi.fn(async (input) => customCredential({ id: "cus-2", label: input.label, scope: input.scope })),
      update: vi.fn(async ({ id, input }) => {
        // The PUT answer carries no attachment snapshot; the hook must keep the inventory's own.
        const { usedBy: _usedBy, usedByThisSite: _usedByThisSite, ...metadata } = customCredential({ id, label: input.label ?? "Example API", username: "saved-user", worksFor: input.worksFor ?? [] });
        return metadata;
      }),
      remove: vi.fn(), useKey: vi.fn(),
    },
    publishTargets: { list: vi.fn(async () => [{ id: "host", label: "Host", configFields: [], credential: { tokenField: "token", fields: [{ name: "token", label: "Token", required: true }] } }]) },
    sourceControlProviders: { list: vi.fn(async () => [{ id: "source", label: "Source" }]) },
  } as unknown as AccessTokensArgs["port"];
  if (options.failingList) vi.mocked(port[options.failingList].list).mockRejectedValue(new Error(`${options.failingList} forbidden`));
  if (options.pendingSourceProviders) vi.mocked(port.sourceControlProviders.list).mockReturnValue(options.pendingSourceProviders as never);
  if (options.pendingPublishCredentials) vi.mocked(port.publish.list).mockReturnValue(options.pendingPublishCredentials);
  const ready = { add: true, existing: true };
  const deps: AccessTokensArgs["deps"] = {
    ACCESS_TOKENS_RESOURCE: "credentials", ACCESS_TOKEN_CATEGORIES: categories, ACCESS_TOKEN_PROVIDER_COPY: providerCopy,
    LEGACY_SENTINEL_LABELS: { publish: "default", "source-control": "default" }, localizePublishTargets, localizeSourceControlProviders,
    sourceControlProviderInfoFromDescriptor: ({ descriptor }) => ({ id: descriptor.id, label: descriptor.label, tokenPageUrl: "", scopeGuidanceKey: "", fields: [] }),
    withPromotedDefault: vi.fn(),
    credentialDraftError: vi.fn(({ value }: { value: string }) => (value === "bad" ? "draft-error" : null)),
    describeApiError: ({ e, fallback }) => `${(e as Error).message}|${fallback}`,
    isApiError: (_error): _error is AdminHttpError => false,
    translateCredentialMessage: ({ message }) => message, requiredFieldsFilled: () => true,
    suggestCredentialWorksFor: vi.fn(({ label }: { label: string }) => [`suggested-for-${label}`]),
    buildCredentialConnectionInput: vi.fn(), buildSourceControlConnectionInput: vi.fn(),
    accessTokenExistingRowReadyToSave: () => ready.existing, accessTokenRowReadyToSave: () => ready.add,
    buildAccessTokenConnectionInput: vi.fn(({ fields }) => ({ token: fields.token }) as never),
    buildAccessTokenUpdatePatch: vi.fn(({ fields, nameChanged }) => (nameChanged ? { label: fields.name.trim() } : { connection: { token: fields.token } as never })),
    classifyAccessTokenSubmitError: () => ({ kind: "generic" }),
  };
  const useContentRefreshSubscription = ({ onRefresh }: { resource: string; onRefresh: () => void }) => { if (options.onRefresh) options.onRefresh.current = onRefresh; };
  const hook = renderHook(() => useAccessTokens({ port, locale: "en", t: (key) => `t(${key})`, deps, hooks: { useFetchQuery: options.useFetchQuery ?? useFetchQuery, useSettlementGeneration, useContentRefreshSubscription } }));
  return { port, deps, ready, ...hook };
}

type Hook = ReturnType<typeof setup>;
const rows = (hook: Hook): AccessTokenRow[] => (hook.result.current.groups ?? []).flatMap((group) => group.rows.map((state) => state.row));
const rowState = (hook: Hook, id: string) => (hook.result.current.groups ?? []).flatMap((group) => group.rows).find((state) => state.row.id === id);
const addForm = (hook: Hook, kind: string, providerId: string) =>
  (hook.result.current.groups ?? []).find((group) => group.info.kind === kind && group.info.providerId === providerId)?.addForm;
const requireRow = (hook: Hook, id: string): AccessTokenRow => {
  const found = rows(hook).find((row) => row.id === id);
  if (!found) throw new Error(`row ${id} not on screen`);
  return found;
};

async function loaded(options?: Parameters<typeof setup>[0]) {
  const hook = setup(options);
  const expected = [...(options?.custom ?? [customCredential()]), ...(options?.publish ?? [publishCredential()]), ...(options?.source ?? [])];
  await waitFor(() => expect(rows(hook).map((row) => row.id).sort()).toEqual(expected.map((row) => row.id).sort()));
  await waitFor(() => expect(addForm(hook, "source-control", "source")).not.toBeUndefined());
  return hook;
}

const HOST = { kind: "publish" as const, providerId: "host" };
const SOURCE = { kind: "source-control" as const, providerId: "source" };

/** Mirrors `withPromotedDefault`'s contract: the promoted row becomes the single default. */
const promote = ({ credentials, promoted }: { credentials: { id: string; isDefault: boolean }[]; promoted: { id: string } }) =>
  credentials.map((credential) => ({ ...credential, isDefault: credential.id === promoted.id }));

export {
  publishCredential, customCredential, sourceCredential, setup, rows, rowState, addForm, requireRow, loaded, HOST, SOURCE, promote,
};
