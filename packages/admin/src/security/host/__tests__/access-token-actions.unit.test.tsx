// @vitest-environment jsdom
import { act, renderHook, waitFor } from "../../../__tests__/fetch-query-support.js";
import { describe, expect, it, vi } from "vitest";
import { useFetchQuery } from "@jini-ai/ui/fetch-query";
import { useSettlementGeneration } from "@jini-ai/ui/panel-kit";
import type { AdminHttpError } from "@jini-ai/core/admin-runtime";

import { localizePublishTargets, localizeSourceControlProviders } from "../../../shell/lib/descriptor-i18n.js";
import type { AdminCustomCredentialSummary, AdminPublishCredentialSummary } from "../../api/security-api.types.js";
import type { AdminSourceControlCredentialSummary } from "../../../source-control/api/source-control-api.types.js";
import { accessTokenDuplicateNameMessage, accessTokenMakeDefaultErrorMessage, accessTokenRemoveErrorMessage, accessTokenSaveErrorMessage } from "../../security-i18n.js";
import type { AccessTokenRow } from "../../access-token-rows.js";
import { useAccessTokens, type AccessTokensArgs } from "../hooks/use-access-tokens.hooks.js";
import { writeCredential } from "../hooks/access-token-store-operations.js";

/**
 * @file Drives `access-token-add-actions.ts`, `access-token-replace-actions.ts` and `access-token-actions.ts` through the real
 * `useAccessTokens` assembly (real stores, drafts and row derivation) over a scripted port. The
 * injected deps are fakes with recognizable output, so each assertion names which collaborator ran.
 */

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

describe("access-token add actions", () => {
  it("opens, edits and closes a provider's add form, suggesting worksFor only for hosting providers", async () => {
    const hook = await loaded();
    act(() => hook.result.current.openAddForm(HOST));
    expect(addForm(hook, "publish", "host")?.visible).toBe(true);

    act(() => hook.result.current.setAddField(HOST, { name: "Deploy", token: "bad" }));
    expect(hook.deps.credentialDraftError).toHaveBeenCalledWith({ value: "bad" }, { locale: "en", required: true });
    expect(addForm(hook, "publish", "host")).toMatchObject({ name: "Deploy", token: "bad", error: "draft-error", worksFor: ["suggested-for-Deploy"] });

    act(() => hook.result.current.setAddField(SOURCE, { name: "Repo" }));
    expect(addForm(hook, "source-control", "source")).toMatchObject({ name: "Repo", worksFor: [] });

    act(() => hook.result.current.closeAddForm(HOST));
    expect(addForm(hook, "publish", "host")).toMatchObject({ visible: false, name: "", token: "", error: null });
  });

  it("refuses to create with a draft error, an unready form or a duplicate name, without calling the port", async () => {
    const hook = await loaded();
    act(() => hook.result.current.setAddField(HOST, { name: "x", token: "bad" }));
    await act(async () => { await hook.result.current.createToken(HOST); });
    expect(addForm(hook, "publish", "host")?.error).toBe("draft-error");

    hook.ready.add = false;
    act(() => hook.result.current.setAddField(HOST, { token: "tok-a" }));
    await act(async () => { await hook.result.current.createToken(HOST); });
    expect(addForm(hook, "publish", "host")?.error).toBeNull();

    hook.ready.add = true;
    act(() => hook.result.current.setAddField(HOST, { name: " main HOST key " }));
    await act(async () => { await hook.result.current.createToken(HOST); });
    expect(addForm(hook, "publish", "host")?.error).toBe(accessTokenDuplicateNameMessage({ locale: "en", name: "main HOST key", provider: "Host" }));
    expect(hook.port.publish.create).not.toHaveBeenCalled();
  });

  it("creates a hosting token with the trimmed label and worksFor, adds the row and resets the form", async () => {
    const hook = await loaded();
    act(() => { hook.result.current.openAddForm(HOST); hook.result.current.setAddField(HOST, { name: " Second ", token: "tok-a" }); });
    await act(async () => { await hook.result.current.createToken(HOST); });
    expect(hook.port.publish.create).toHaveBeenCalledWith({ label: "Second", connection: { token: "tok-a" }, worksFor: ["suggested-for- Second "] });
    expect(requireRow(hook, "pub-2").name).toBe("Second");
    expect(addForm(hook, "publish", "host")).toMatchObject({ visible: false, name: "", saving: false, error: null });
  });

  it("creates a source-control token without a worksFor field", async () => {
    const hook = await loaded();
    act(() => hook.result.current.setAddField(SOURCE, { name: "Repo", token: "tok-a" }));
    await act(async () => { await hook.result.current.createToken(SOURCE); });
    expect(hook.port.sourceControl.create).toHaveBeenCalledWith({ label: "Repo", connection: { token: "tok-a" } });
    expect(requireRow(hook, "src-2").name).toBe("Repo");
  });

  it("shows the save-error sentence when the create call fails, keeping the draft", async () => {
    const hook = await loaded();
    vi.mocked(hook.port.publish.create).mockRejectedValueOnce(new Error("rejected"));
    act(() => hook.result.current.setAddField(HOST, { name: "Second", token: "tok-a" }));
    await act(async () => { await hook.result.current.createToken(HOST); });
    expect(addForm(hook, "publish", "host")).toMatchObject({
      name: "Second", saving: false, error: accessTokenSaveErrorMessage({ locale: "en", error: "rejected|t(Could not confirm the credential status. Refresh the page and try again.)" }),
    });
  });

  it("edits and resets the custom add form, with token validation and worksFor suggestion", async () => {
    const hook = await loaded();
    act(() => hook.result.current.setCustomAddField({ name: "Mail", token: "bad" }));
    expect(hook.result.current.customAddForm).toMatchObject({ name: "Mail", token: "bad", error: "draft-error", worksFor: ["suggested-for-Mail"] });
    act(() => hook.result.current.resetCustomAddForm());
    expect(hook.result.current.customAddForm).toMatchObject({ name: "", token: "", error: null, saving: false, worksFor: [] });
  });

  it("returns false without saving for a draft error, an incomplete form or a name taken in the same scope", async () => {
    const hook = await loaded();
    let saved = true;
    act(() => hook.result.current.setCustomAddField({ name: "Mail", token: "bad", baseUrl: "https://mail.example.test" }));
    await act(async () => { saved = await hook.result.current.createCustomCredential(); });
    expect(saved).toBe(false);
    expect(hook.result.current.customAddForm.error).toBe("draft-error");

    act(() => hook.result.current.setCustomAddField({ token: "tok-a", baseUrl: "not a url" }));
    await act(async () => { saved = await hook.result.current.createCustomCredential(); });
    expect(saved).toBe(false);

    act(() => hook.result.current.setCustomAddField({ name: " example api ", baseUrl: "https://mail.example.test" }));
    await act(async () => { saved = await hook.result.current.createCustomCredential(); });
    expect(saved).toBe(false);
    expect(hook.result.current.customAddForm.error).toBe(accessTokenDuplicateNameMessage({ locale: "en", name: "example api", provider: "t(this workspace)" }));
    expect(hook.port.custom.create).not.toHaveBeenCalled();
  });

  it("creates a site-scoped custom credential with trimmed fields and resets the form", async () => {
    const hook = await loaded();
    let saved = false;
    act(() => hook.result.current.setCustomAddField({ name: " Mail ", token: "tok-a", username: " me ", baseUrl: " https://mail.example.test ", additionalHosts: "https://cdn.example.test" }));
    await act(async () => { saved = await hook.result.current.createCustomCredential(); });
    expect(saved).toBe(true);
    expect(hook.port.custom.create).toHaveBeenCalledWith({
      scope: "site", label: "Mail", category: "general", baseUrl: "https://mail.example.test",
      connection: { token: "tok-a", username: "me" }, worksFor: ["suggested-for- Mail "], additionalHosts: ["https://cdn.example.test"],
    });
    expect(requireRow(hook, "cus-2").name).toBe("Mail");
    expect(hook.result.current.customAddForm).toMatchObject({ name: "", token: "", saving: false, error: null });
  });

  it("creates in the project scope when project keys are available, and reports a failed create", async () => {
    const hook = await loaded({ projectKeysAvailable: true });
    await waitFor(() => expect(hook.result.current.projectKeysAvailable).toBe(true));
    vi.mocked(hook.port.custom.create).mockRejectedValueOnce(new Error("quota"));
    let saved = true;
    // The site-scoped "Example API" row does not block the same name in the project scope.
    act(() => hook.result.current.setCustomAddField({ name: "Example API", token: "tok-a", baseUrl: "https://mail.example.test" }));
    await act(async () => { saved = await hook.result.current.createCustomCredential(); });
    expect(saved).toBe(false);
    expect(vi.mocked(hook.port.custom.create).mock.calls[0]?.[0]).toMatchObject({ scope: "project", label: "Example API" });
    expect(hook.result.current.customAddForm).toMatchObject({ saving: false, error: accessTokenSaveErrorMessage({ locale: "en", error: "quota|t(Could not confirm the credential status. Refresh the page and try again.)" }) });
  });
});

describe("access-token replace actions", () => {
  it("ignores edits before stores load so the first draft preserves saved metadata", async () => {
    let resolve!: (value: Awaited<ReturnType<AccessTokensArgs["port"]["publish"]["list"]>>) => void;
    const pendingPublishCredentials = new Promise<Awaited<ReturnType<AccessTokensArgs["port"]["publish"]["list"]>>>(done => { resolve = done; });
    const hook = setup({ pendingPublishCredentials, custom: [customCredential({ username: "saved-user", worksFor: ["api"] })] });
    expect(hook.result.current.groups).toBeUndefined();
    act(() => hook.result.current.setExistingField({ rowId: "cus-1", patch: { token: "bad" } }));

    await act(async () => {
      resolve({ credentials: [publishCredential()], executionMode: "hosted-api-only" });
      await pendingPublishCredentials;
    });
    await waitFor(() => expect(rowState(hook, "cus-1")?.name).toBe("Example API"));
    expect(rowState(hook, "cus-1")).toMatchObject({
      name: "Example API", username: "saved-user", worksFor: ["api"], token: "", error: null,
    });
    act(() => hook.result.current.setExistingField({ rowId: "cus-1", patch: { token: "new-token" } }));
    expect(rowState(hook, "cus-1")).toMatchObject({
      name: "Example API", username: "saved-user", worksFor: ["api"], token: "new-token", error: null,
    });
  });

  it("guards a hosting replace on draft error, readiness and a duplicate sibling name", async () => {
    const hook = await loaded();
    act(() => hook.result.current.setExistingField({ rowId: "pub-1", patch: { token: "bad" } }));
    await act(async () => { await hook.result.current.replaceToken(requireRow(hook, "pub-1")); });
    expect(rowState(hook, "pub-1")?.error).toBe("draft-error");

    hook.ready.existing = false;
    act(() => hook.result.current.setExistingField({ rowId: "pub-1", patch: { token: "tok-a" } }));
    await act(async () => { await hook.result.current.replaceToken(requireRow(hook, "pub-1")); });
    expect(rowState(hook, "pub-1")?.saving).toBe(false);

    hook.ready.existing = true;
    act(() => hook.result.current.setAddField(HOST, { name: "Second", token: "tok-a" }));
    await act(async () => { await hook.result.current.createToken(HOST); });
    act(() => hook.result.current.setExistingField({ rowId: "pub-1", patch: { name: "second" } }));
    await act(async () => { await hook.result.current.replaceToken(requireRow(hook, "pub-1")); });
    expect(rowState(hook, "pub-1")?.error).toBe(accessTokenDuplicateNameMessage({ locale: "en", name: "second", provider: "Host" }));
    expect(hook.port.publish.update).not.toHaveBeenCalled();
  });

  it("renames a hosting token through the injected patch builder and reseeds the draft from the saved row", async () => {
    const hook = await loaded();
    act(() => hook.result.current.setExistingField({ rowId: "pub-1", patch: { name: " Renamed " } }));
    await act(async () => { await hook.result.current.replaceToken(requireRow(hook, "pub-1")); });
    expect(hook.deps.buildAccessTokenUpdatePatch).toHaveBeenCalledWith(expect.objectContaining({ nameChanged: true, hasToken: false }), { currentWorksFor: ["host"] });
    expect(hook.port.publish.update).toHaveBeenCalledWith({ id: "pub-1", input: { label: "Renamed" } });
    expect(rowState(hook, "pub-1")).toMatchObject({ name: "Renamed", token: "", saving: false, error: null, worksFor: ["host"] });
    expect(requireRow(hook, "pub-1").name).toBe("Renamed");
  });

  it("replaces a source-control token (no worksFor on the result) and reports a failed hosting replace", async () => {
    const hook = await loaded();
    act(() => hook.result.current.setAddField(SOURCE, { name: "Repo", token: "tok-a" }));
    await act(async () => { await hook.result.current.createToken(SOURCE); });
    act(() => hook.result.current.setExistingField({ rowId: "src-2", patch: { token: "tok-b" } }));
    await act(async () => { await hook.result.current.replaceToken(requireRow(hook, "src-2")); });
    expect(hook.port.sourceControl.update).toHaveBeenCalledWith({ id: "src-2", input: { connection: { token: "tok-b" } } });
    expect(rowState(hook, "src-2")).toMatchObject({ token: "", worksFor: [], error: null });

    vi.mocked(hook.port.publish.update).mockRejectedValueOnce(new Error("expired"));
    act(() => hook.result.current.setExistingField({ rowId: "pub-1", patch: { token: "tok-c" } }));
    await act(async () => { await hook.result.current.replaceToken(requireRow(hook, "pub-1")); });
    expect(rowState(hook, "pub-1")).toMatchObject({ saving: false, token: "tok-c", error: accessTokenSaveErrorMessage({ locale: "en", error: "expired|t(Could not confirm the credential status. Refresh the page and try again.)" }) });
  });

  it("guards a custom replace on draft error, readiness and a same-scope duplicate", async () => {
    const hook = await loaded({ custom: [customCredential(), customCredential({ id: "cus-9", label: "Other API" })] });
    act(() => hook.result.current.setExistingField({ rowId: "cus-1", patch: { token: "bad" } }));
    await act(async () => { await hook.result.current.replaceToken(requireRow(hook, "cus-1")); });
    expect(rowState(hook, "cus-1")?.error).toBe("draft-error");

    hook.ready.existing = false;
    act(() => hook.result.current.setExistingField({ rowId: "cus-1", patch: { token: "tok-a" } }));
    await act(async () => { await hook.result.current.replaceToken(requireRow(hook, "cus-1")); });

    hook.ready.existing = true;
    act(() => hook.result.current.setExistingField({ rowId: "cus-1", patch: { name: "other api" } }));
    await act(async () => { await hook.result.current.replaceToken(requireRow(hook, "cus-1")); });
    expect(rowState(hook, "cus-1")?.error).toBe(accessTokenDuplicateNameMessage({ locale: "en", name: "other api", provider: "t(this workspace)" }));
    expect(hook.port.custom.update).not.toHaveBeenCalled();
  });

  it("replaces a custom credential, keeping the inventory's usage facts and reseeding the saved username", async () => {
    const hook = await loaded();
    act(() => hook.result.current.setExistingField({ rowId: "cus-1", patch: { name: " Example API v2 ", token: "tok-a" } }));
    await act(async () => { await hook.result.current.replaceToken(requireRow(hook, "cus-1")); });
    expect(hook.port.custom.update).toHaveBeenCalledWith({ id: "cus-1", input: { label: "Example API v2", connection: { token: "tok-a" } } });
    expect(rowState(hook, "cus-1")).toMatchObject({ name: "Example API v2", username: "saved-user", token: "", saving: false, error: null });
    const replaced = requireRow(hook, "cus-1");
    expect(replaced.name).toBe("Example API v2");
    expect(replaced.usedByThisSite).toBe(true);
  });

  it("reports a failed custom replace with the save-error sentence", async () => {
    const hook = await loaded();
    vi.mocked(hook.port.custom.update).mockRejectedValueOnce(new Error("denied"));
    act(() => hook.result.current.setExistingField({ rowId: "cus-1", patch: { token: "tok-a" } }));
    await act(async () => { await hook.result.current.replaceToken(requireRow(hook, "cus-1")); });
    expect(rowState(hook, "cus-1")).toMatchObject({ saving: false, error: accessTokenSaveErrorMessage({ locale: "en", error: "denied|t(Could not confirm the credential status. Refresh the page and try again.)" }) });
  });
});

/** Mirrors `withPromotedDefault`'s contract: the promoted row becomes the single default. */
const promote = ({ credentials, promoted }: { credentials: { id: string; isDefault: boolean }[]; promoted: { id: string } }) =>
  credentials.map((credential) => ({ ...credential, isDefault: credential.id === promoted.id }));

describe("access-token remove, make-default and custom-key actions", () => {
  it("removes a custom credential and re-reads the custom inventory", async () => {
    const hook = await loaded({ custom: [customCredential(), customCredential({ id: "cus-9", label: "Other API" })] });
    vi.mocked(hook.port.custom.list).mockResolvedValue({ credentials: [customCredential({ id: "cus-9", label: "Other API" })] } as never);
    await act(async () => { await hook.result.current.removeToken(requireRow(hook, "cus-1")); });
    expect(hook.port.custom.remove).toHaveBeenCalledWith({ id: "cus-1" });
    expect(rows(hook).map((row) => row.id).sort()).toEqual(["cus-9", "pub-1"]);
    expect(rowState(hook, "cus-9")).toMatchObject({ saving: false, error: null });
  });

  it("removes a hosting token through the publish port and a source token through the source-control port", async () => {
    const hook = await loaded();
    act(() => hook.result.current.setAddField(SOURCE, { name: "Repo", token: "tok-a" }));
    await act(async () => { await hook.result.current.createToken(SOURCE); });
    vi.mocked(hook.port.publish.list).mockResolvedValue({ credentials: [], executionMode: "hosted-api-only" } as never);
    await act(async () => { await hook.result.current.removeToken(requireRow(hook, "pub-1")); });
    expect(hook.port.publish.remove).toHaveBeenCalledWith({ id: "pub-1" });
    expect(rows(hook).map((row) => row.id)).not.toContain("pub-1");

    await act(async () => { await hook.result.current.removeToken(requireRow(hook, "src-2")); });
    expect(hook.port.sourceControl.remove).toHaveBeenCalledWith({ id: "src-2" });
    expect(hook.port.publish.remove).toHaveBeenCalledTimes(1);
    expect(rows(hook).map((row) => row.id)).toEqual(["cus-1"]);
  });

  it("keeps the row and shows the remove-error sentence when the remove call fails", async () => {
    const hook = await loaded();
    vi.mocked(hook.port.publish.remove).mockRejectedValueOnce(new Error("forbidden"));
    await act(async () => { await hook.result.current.removeToken(requireRow(hook, "pub-1")); });
    expect(rowState(hook, "pub-1")).toMatchObject({
      saving: false, error: accessTokenRemoveErrorMessage({ locale: "en", error: "forbidden|t(Could not confirm the credential status. Refresh the page and try again.)" }),
    });
  });

  it("reports a failed re-read after a successful remove as a load problem, not a failed remove", async () => {
    const hook = await loaded();
    vi.mocked(hook.port.publish.list).mockRejectedValue(new Error("offline"));
    await act(async () => { await hook.result.current.removeToken(requireRow(hook, "pub-1")); });
    expect(rows(hook).map((row) => row.id)).not.toContain("pub-1");
    expect(hook.result.current.loadError).toContain("offline");
  });

  it("does nothing when asked to make the current default the default", async () => {
    const hook = await loaded();
    await act(async () => { await hook.result.current.makeDefault(requireRow(hook, "pub-1")); });
    expect(hook.port.publish.update).not.toHaveBeenCalled();
    expect(rowState(hook, "pub-1")).toMatchObject({ saving: false, error: null });
  });

  it("promotes a hosting token from the server's answer and then adopts the re-read list", async () => {
    const hook = await loaded();
    act(() => hook.result.current.setAddField(HOST, { name: "Second", token: "tok-a" }));
    await act(async () => { await hook.result.current.createToken(HOST); });
    vi.mocked(hook.deps.withPromotedDefault).mockImplementation(promote as never);
    const reread = [publishCredential({ isDefault: false }), publishCredential({ id: "pub-2", label: "Second", isDefault: true, worksFor: [] })];
    vi.mocked(hook.port.publish.list).mockResolvedValue({ credentials: reread, executionMode: "hosted-api-only" } as never);
    await act(async () => { await hook.result.current.makeDefault(requireRow(hook, "pub-2")); });
    expect(hook.port.publish.update).toHaveBeenCalledWith({ id: "pub-2", input: { isDefault: true } });
    expect(hook.deps.withPromotedDefault).toHaveBeenCalledWith(expect.objectContaining({ promoted: expect.objectContaining({ id: "pub-2" }) }));
    expect(requireRow(hook, "pub-2").isDefault).toBe(true);
    expect(requireRow(hook, "pub-1").isDefault).toBe(false);
    expect(rowState(hook, "pub-2")).toMatchObject({ saving: false, error: null });
  });

  it("keeps the confirmed promotion on screen when only the reconcile re-read fails", async () => {
    const hook = await loaded();
    vi.mocked(hook.port.sourceControl.create).mockResolvedValueOnce(sourceCredential({ id: "src-3", label: "Repo", isDefault: false }));
    act(() => hook.result.current.setAddField(SOURCE, { name: "Repo", token: "tok-a" }));
    await act(async () => { await hook.result.current.createToken(SOURCE); });
    vi.mocked(hook.deps.withPromotedDefault).mockImplementation(promote as never);
    vi.mocked(hook.port.sourceControl.list).mockRejectedValue(new Error("offline"));
    await act(async () => { await hook.result.current.makeDefault(requireRow(hook, "src-3")); });
    expect(hook.port.sourceControl.update).toHaveBeenCalledWith({ id: "src-3", input: { isDefault: true } });
    expect(requireRow(hook, "src-3").isDefault).toBe(true);
    expect(rowState(hook, "src-3")).toMatchObject({ saving: false, error: null });
  });

  it("shows the make-default error sentence when the promotion itself is rejected", async () => {
    const hook = await loaded();
    act(() => hook.result.current.setAddField(HOST, { name: "Second", token: "tok-a" }));
    await act(async () => { await hook.result.current.createToken(HOST); });
    vi.mocked(hook.port.publish.update).mockRejectedValueOnce(new Error("conflict"));
    await act(async () => { await hook.result.current.makeDefault(requireRow(hook, "pub-2")); });
    expect(hook.deps.withPromotedDefault).not.toHaveBeenCalled();
    expect(requireRow(hook, "pub-2").isDefault).toBe(false);
    expect(rowState(hook, "pub-2")).toMatchObject({
      saving: false, error: accessTokenMakeDefaultErrorMessage({ locale: "en", error: "conflict|t(Could not confirm the credential status. Refresh the page and try again.)" }),
    });
  });

  it("attaches a project key once per pending click, reloads every store and clears the busy state", async () => {
    const hook = await loaded({ custom: [customCredential({ scope: "project", id: "cus-p" })], projectKeysAvailable: true });
    let release: () => void = () => {};
    vi.mocked(hook.port.custom.useKey).mockImplementationOnce(() => new Promise<void>((resolve) => { release = resolve; }) as never);
    const listCalls = vi.mocked(hook.port.publish.list).mock.calls.length;
    let first: Promise<void> = Promise.resolve();
    act(() => { first = hook.result.current.setCustomKeyUse({ row: requireRow(hook, "cus-p"), use: true }); });
    expect(hook.result.current.customKeyBusy["cus-p"]).toEqual({ saving: true, error: null });
    await act(async () => { await hook.result.current.setCustomKeyUse({ row: requireRow(hook, "cus-p"), use: true }); });
    expect(hook.port.custom.useKey).toHaveBeenCalledTimes(1);
    await act(async () => { release(); await first; });
    expect(hook.port.custom.useKey).toHaveBeenCalledWith({ keyId: "cus-p", use: true });
    expect(vi.mocked(hook.port.publish.list).mock.calls.length).toBeGreaterThan(listCalls);
    expect(hook.result.current.customKeyBusy["cus-p"]).toEqual({ saving: false, error: null });
  });

  it("ignores site-scoped keys, and reports a failed detach so a retry can run", async () => {
    const hook = await loaded({ custom: [customCredential(), customCredential({ scope: "project", id: "cus-p", label: "Project API" })], projectKeysAvailable: true });
    await act(async () => { await hook.result.current.setCustomKeyUse({ row: requireRow(hook, "cus-1"), use: false }); });
    expect(hook.port.custom.useKey).not.toHaveBeenCalled();
    expect(hook.result.current.customKeyBusy["cus-1"]).toBeUndefined();

    vi.mocked(hook.port.custom.useKey).mockRejectedValueOnce(new Error("locked"));
    await act(async () => { await hook.result.current.setCustomKeyUse({ row: requireRow(hook, "cus-p"), use: false }); });
    expect(hook.result.current.customKeyBusy["cus-p"]).toEqual({ saving: false, error: "locked|t(Could not confirm the credential status. Refresh the page and try again.)" });
    await act(async () => { await hook.result.current.setCustomKeyUse({ row: requireRow(hook, "cus-p"), use: false }); });
    expect(hook.port.custom.useKey).toHaveBeenNthCalledWith(2, { keyId: "cus-p", use: false });
    expect(hook.result.current.customKeyBusy["cus-p"]).toEqual({ saving: false, error: null });
  });
});

describe("access-token actions during a failed background refresh", () => {
  it.each([
    ["hosting", "publish", HOST, "pub-2"],
    ["source-control", "sourceControl", SOURCE, "src-2"],
  ] as const)("adds a new %s token alongside the retained inventory when a reload fails during creation", async (_name, store, ref, newId) => {
    const onRefresh: { current: (() => void) | null } = { current: null };
    const hook = await loaded({ onRefresh, source: [sourceCredential()] });
    const answer = store === "publish" ? publishCredential({ id: newId, label: "Fresh", isDefault: false }) : sourceCredential({ id: newId, label: "Fresh", isDefault: false });
    let release: (value: typeof answer) => void = () => {};
    vi.mocked(hook.port[store].create).mockImplementationOnce((() => new Promise((resolve) => { release = resolve; })) as never);
    act(() => hook.result.current.setAddField(ref, { name: "Fresh", token: "tok-a" }));
    const pending = hook.result.current.createToken(ref);
    vi.mocked(hook.port[store].list).mockRejectedValue(new Error("offline"));
    await act(async () => { onRefresh.current!(); });
    await waitFor(() => expect(hook.result.current.loadError).toBe("Couldn't load saved access tokens: offline|t(Could not confirm the credential status. Refresh the page and try again.)"));
    await act(async () => { release(answer); await pending; });
    expect(rows(hook).filter((row) => row.kind === ref.kind).map((row) => row.id)).toEqual([store === "publish" ? "pub-1" : "src-1", newId]);
    expect(hook.result.current.groups?.find(group => group.info.kind === ref.kind)?.stale).toBe(true);
  });

  it.each([
    ["hosting", "publish", HOST, "pub-2"],
    ["source-control", "sourceControl", SOURCE, "src-2"],
  ] as const)("promotes a %s token within the retained inventory when a reload fails mid-flight", async (_name, store, ref, newId) => {
    const onRefresh: { current: (() => void) | null } = { current: null };
    const hook = await loaded({ onRefresh });
    vi.mocked(hook.deps.withPromotedDefault).mockImplementation(promote as never);
    // A created token is not the default (the source-control fake answers isDefault: true by default).
    if (store === "sourceControl") vi.mocked(hook.port.sourceControl.create).mockResolvedValueOnce(sourceCredential({ id: newId, label: "Second", isDefault: false }));
    act(() => hook.result.current.setAddField(ref, { name: "Second", token: "tok-a" }));
    await act(async () => { await hook.result.current.createToken(ref); });
    const answer = store === "publish" ? publishCredential({ id: newId, label: "Second", isDefault: true }) : sourceCredential({ id: newId, label: "Second", isDefault: true });
    let release: (value: typeof answer) => void = () => {};
    vi.mocked(hook.port[store].update).mockImplementationOnce((() => new Promise((resolve) => { release = resolve; })) as never);
    const pending = hook.result.current.makeDefault(requireRow(hook, newId));
    // A refresh lands while the promotion is in flight and this store's re-read fails.
    vi.mocked(hook.port[store].list).mockRejectedValue(new Error("offline"));
    await act(async () => { onRefresh.current!(); });
    await waitFor(() => expect(hook.result.current.loadError).toBe("Couldn't load saved access tokens: offline|t(Could not confirm the credential status. Refresh the page and try again.)"));
    const retained = store === "publish"
      ? [publishCredential(), publishCredential({ id: newId, label: "Second", isDefault: false, worksFor: ["suggested-for-Second"] })]
      : [sourceCredential({ id: newId, label: "Second", isDefault: false })];
    await act(async () => { release(answer); await pending; });
    expect(hook.deps.withPromotedDefault).toHaveBeenCalledWith({ credentials: retained, promoted: answer });
    expect(rows(hook).filter(row => row.kind === ref.kind).map(row => [row.id, row.isDefault]))
      .toEqual(store === "publish" ? [["pub-1", false], [newId, true]] : [[newId, true]]);
    expect(hook.result.current.groups?.find(group => group.info.kind === ref.kind)?.stale).toBe(true);
  });
});


describe("access-token reloads", () => {
  it("retains stale custom rows, updates healthy stores and names the custom reload failure", async () => {
    const onRefresh: { current: (() => void) | null } = { current: null };
    const hook = await loaded({ onRefresh });
    vi.mocked(hook.port.custom.list).mockRejectedValue(new Error("vault locked"));
    vi.mocked(hook.port.publish.list).mockResolvedValue({ credentials: [publishCredential({ id: "pub-9" })], executionMode: "hosted-api-only" });
    vi.mocked(hook.port.sourceControl.list).mockResolvedValue({ credentials: [sourceCredential()] });
    await act(async () => { onRefresh.current!(); });
    await waitFor(() => expect(hook.result.current.loadError).toBe("Couldn't load saved access tokens: vault locked|t(Could not confirm the credential status. Refresh the page and try again.)"));
    expect(rows(hook).map((row) => row.id).sort()).toEqual(["cus-1", "pub-9", "src-1"]);
    expect(hook.result.current.groups?.map(group => [group.info.kind, group.stale]).sort()).toEqual([
      ["custom", true], ["publish", false], ["source-control", false],
    ]);
  });

  it("retains stale publish and source-control inventories while accepting new custom rows and recovers on success", async () => {
    const onRefresh: { current: (() => void) | null } = { current: null };
    const hook = await loaded({ onRefresh, source: [sourceCredential()] });
    vi.mocked(hook.port.publish.list).mockRejectedValue(new Error("hosting offline"));
    vi.mocked(hook.port.sourceControl.list).mockRejectedValue(new Error("source offline"));
    vi.mocked(hook.port.custom.list).mockResolvedValue({ credentials: [customCredential({ id: "cus-2" })] });
    await act(async () => { onRefresh.current!(); });
    await waitFor(() => expect(hook.result.current.loadError).toBe("Couldn't load saved access tokens: hosting offline|t(Could not confirm the credential status. Refresh the page and try again.)"));
    expect(rows(hook).map(row => row.id).sort()).toEqual(["cus-2", "pub-1", "src-1"]);
    expect(hook.result.current.totalCount).toBe(3);
    expect(hook.result.current.matchCount).toBe(3);
    expect(hook.result.current.groups?.map(group => [group.info.kind, group.stale]).sort()).toEqual([
      ["custom", false], ["publish", true], ["source-control", true],
    ]);
    // Repeated failures must retain the same successful snapshot, including while filtering.
    act(() => hook.result.current.setQuery("Main host"));
    await act(async () => { onRefresh.current!(); });
    expect(rows(hook).map(row => row.id)).toEqual(["pub-1"]);
    expect(hook.result.current.totalCount).toBe(3);
    expect(hook.result.current.matchCount).toBe(1);
    act(() => { hook.result.current.setQuery(""); hook.result.current.setCategory("hosting"); });
    expect(rows(hook).map(row => row.id)).toEqual(["pub-1"]);
    act(() => hook.result.current.setCategory("all"));
    vi.mocked(hook.port.publish.list).mockResolvedValue({ credentials: [publishCredential({ id: "pub-2" })], executionMode: "hosted-api-only" });
    vi.mocked(hook.port.sourceControl.list).mockResolvedValue({ credentials: [] });
    await act(async () => { onRefresh.current!(); });
    await waitFor(() => expect(hook.result.current.loadError).toBeNull());
    expect(rows(hook).map(row => row.id).sort()).toEqual(["cus-2", "pub-2"]);
    expect(hook.result.current.groups?.map(group => group.stale)).toEqual([false, false, false]);
  });

  it("marks a previously empty successful hosting inventory stale instead of making it unavailable", async () => {
    const onRefresh: { current: (() => void) | null } = { current: null };
    const hook = await loaded({ onRefresh, publish: [] });
    vi.mocked(hook.port.publish.list).mockRejectedValue(new Error("hosting offline"));
    await act(async () => { onRefresh.current!(); });
    await waitFor(() => expect(hook.result.current.loadError).toBe("Couldn't load saved access tokens: hosting offline|t(Could not confirm the credential status. Refresh the page and try again.)"));
    expect(hook.result.current.groups?.find(group => group.info.kind === "publish")).toMatchObject({ stale: true, rows: [] });
  });

  it.each(["publish", "custom"] as const)("keeps an initially unavailable %s inventory unavailable on another failure, then recovers", async store => {
    const onRefresh: { current: (() => void) | null } = { current: null };
    const hook = setup({ onRefresh, failingList: store });
    await waitFor(() => expect(hook.result.current.loadError).toBe(`Couldn't load saved access tokens: ${store} forbidden|t(Could not confirm the credential status. Refresh the page and try again.)`));
    await act(async () => { onRefresh.current!(); });
    expect(rows(hook).map(row => row.id)).toEqual(store === "publish" ? ["cus-1"] : ["pub-1"]);
    expect(hook.result.current.groups?.some(group => group.info.kind === store)).toBe(false);
    expect(hook.result.current.groups?.map(group => group.stale)).toEqual([false, false]);
    if (store === "publish") vi.mocked(hook.port.publish.list).mockResolvedValue({ credentials: [publishCredential()], executionMode: "hosted-api-only" });
    else vi.mocked(hook.port.custom.list).mockResolvedValue({ credentials: [customCredential()] });
    await act(async () => { onRefresh.current!(); });
    await waitFor(() => expect(hook.result.current.loadError).toBeNull());
    expect(rows(hook).map(row => row.id).sort()).toEqual(["cus-1", "pub-1"]);
    expect(hook.result.current.groups?.map(group => group.stale)).toEqual([false, false, false]);
  });

  it("ignores an older reload that settles after a newer one", async () => {
    const onRefresh: { current: (() => void) | null } = { current: null };
    const hook = await loaded({ onRefresh });
    let failOlder: (error: Error) => void = () => {};
    vi.mocked(hook.port.publish.list).mockImplementationOnce((() => new Promise((_resolve, reject) => { failOlder = reject; })) as never);
    await act(async () => { onRefresh.current!(); });
    vi.mocked(hook.port.publish.list).mockResolvedValueOnce({ credentials: [publishCredential({ id: "pub-9", label: "Newer" })], executionMode: "hosted-api-only" } as never);
    await act(async () => { onRefresh.current!(); });
    await waitFor(() => expect(rows(hook).map((row) => row.id).sort()).toEqual(["cus-1", "pub-9"]));
    await act(async () => { failOlder(new Error("stale failure")); });
    expect(hook.result.current.loadError).toBeNull();
    expect(rows(hook).map((row) => row.id).sort()).toEqual(["cus-1", "pub-9"]);
    expect(hook.result.current.groups?.map(group => group.stale)).toEqual([false, false, false]);
  });

  it("does not let an older success replace the retained rows or clear a newer stale notice", async () => {
    const onRefresh: { current: (() => void) | null } = { current: null };
    const hook = await loaded({ onRefresh });
    type Snapshot = Awaited<ReturnType<AccessTokensArgs["port"]["publish"]["list"]>>;
    let releaseOlder: (value: Snapshot) => void = () => {};
    vi.mocked(hook.port.publish.list).mockImplementationOnce(() => new Promise(resolve => { releaseOlder = resolve; }));
    await act(async () => { onRefresh.current!(); });
    vi.mocked(hook.port.publish.list).mockRejectedValueOnce(new Error("newer failure"));
    await act(async () => { onRefresh.current!(); });
    await waitFor(() => expect(hook.result.current.loadError).toBe("Couldn't load saved access tokens: newer failure|t(Could not confirm the credential status. Refresh the page and try again.)"));
    await act(async () => { releaseOlder({ credentials: [publishCredential({ id: "pub-old" })], executionMode: "hosted-api-only" }); });
    expect(rows(hook).map(row => row.id).sort()).toEqual(["cus-1", "pub-1"]);
    expect(hook.result.current.groups?.find(group => group.info.kind === "publish")?.stale).toBe(true);
    expect(hook.result.current.loadError).toBe("Couldn't load saved access tokens: newer failure|t(Could not confirm the credential status. Refresh the page and try again.)");
  });
});

describe("access-token first load with one failed store", () => {
  it("names a failed hosting list, hides the hosting providers and still shows the other stores", async () => {
    const hook = setup({ failingList: "publish" });
    await waitFor(() => expect(hook.result.current.loadError).toBe("Couldn't load saved access tokens: publish forbidden|t(Could not confirm the credential status. Refresh the page and try again.)"));
    await waitFor(() => expect(hook.result.current.groups?.map((group) => group.info.providerId)).toEqual(["cus-1", "source"]));
    expect(rows(hook).map((row) => row.id)).toEqual(["cus-1"]);
  });

  it("names a failed custom inventory and still shows the hosting and source-control providers", async () => {
    const hook = setup({ failingList: "custom" });
    await waitFor(() => expect(hook.result.current.loadError).toBe("Couldn't load saved access tokens: custom forbidden|t(Could not confirm the credential status. Refresh the page and try again.)"));
    await waitFor(() => expect(hook.result.current.groups?.map((group) => group.info.providerId).sort()).toEqual(["host", "source"]));
    expect(rows(hook).map((row) => row.id)).toEqual(["pub-1"]);
  });
});

describe("access-token row derivation", () => {
  it("names legacy sentinel rows after their provider's catalog label, numbering the second one per provider", async () => {
    const hook = setup({
      publish: [publishCredential({ id: "pub-a", label: "default" }), publishCredential({ id: "pub-b", label: "default-proj1", isDefault: false }), publishCredential({ id: "pub-c", label: "Named key", isDefault: false })],
      source: [sourceCredential({ id: "src-a", label: "default" })],
    });
    await waitFor(() => expect(rows(hook).map((row) => row.id).sort()).toEqual(["cus-1", "pub-a", "pub-b", "pub-c", "src-a"]));
    expect(requireRow(hook, "pub-a").name).toBe("Host token");
    expect(requireRow(hook, "pub-b").name).toBe("Host token 2");
    expect(requireRow(hook, "pub-c").name).toBe("Named key");
    expect(requireRow(hook, "src-a").name).toBe("Source token");
  });

  it("files a custom credential an older server sent without a category under General", async () => {
    const { category: _category, ...uncategorized } = customCredential({ id: "cus-old" });
    const hook = setup({ custom: [uncategorized as AdminCustomCredentialSummary] });
    await waitFor(() => expect(rows(hook).map((row) => row.id).sort()).toEqual(["cus-old", "pub-1"]));

    act(() => hook.result.current.setCategory("general"));
    expect(hook.result.current.groups?.map((group) => group.info.providerId)).toContain("cus-old");
    act(() => hook.result.current.setCategory("hosting"));
    expect(hook.result.current.groups?.map((group) => group.info.providerId)).not.toContain("cus-old");
  });
});


describe("access-token submit failures", () => {
  it("names a duplicate-label rejection after the attempted name and the provider", async () => {
    const hook = await loaded();
    hook.deps.classifyAccessTokenSubmitError = () => ({ kind: "duplicate-label" });
    vi.mocked(hook.port.publish.create).mockRejectedValueOnce(new Error("conflict"));
    act(() => hook.result.current.setAddField(HOST, { name: "Second", token: "tok-a" }));
    await act(async () => { await hook.result.current.createToken(HOST); });
    expect(addForm(hook, "publish", "host")?.error).toBe(accessTokenDuplicateNameMessage({ locale: "en", name: "Second", provider: "Host" }));
  });

  it("shows a validation rejection's own detail, through the credential-message translator", async () => {
    const hook = await loaded();
    hook.deps.classifyAccessTokenSubmitError = () => ({ kind: "validation", detail: "token is too short" });
    hook.deps.translateCredentialMessage = ({ message, locale }) => `${locale}:${message}`;
    vi.mocked(hook.port.publish.create).mockRejectedValueOnce(new Error("bad request"));
    act(() => hook.result.current.setAddField(HOST, { name: "Second", token: "tok-a" }));
    await act(async () => { await hook.result.current.createToken(HOST); });
    expect(addForm(hook, "publish", "host")?.error).toBe(accessTokenSaveErrorMessage({ locale: "en", error: "en:token is too short" }));
  });

  it("refuses to create a hosting or source-control token whose patch carries no connection, without calling the port", async () => {
    // `writeCredential`'s `patch.connection` is optional in its exported signature, so a create
    // without one is a legal call; it must reject with its own message before any port write.
    const { port } = setup();
    await expect(writeCredential({ port, kind: "publish", mode: { type: "create", label: "Second" }, patch: {} })).rejects.toThrow("new publish credential has no connection");
    expect(port.publish.create).not.toHaveBeenCalled();

    await expect(writeCredential({ port, kind: "source-control", mode: { type: "create", label: "Repo" }, patch: {} })).rejects.toThrow("new source control credential has no connection");
    expect(port.sourceControl.create).not.toHaveBeenCalled();
  });

  it("replaces one hosting token in place and leaves its sibling rows untouched", async () => {
    const hook = setup({ publish: [publishCredential(), publishCredential({ id: "pub-2", label: "Backup key", isDefault: false })] });
    await waitFor(() => expect(rows(hook).map((row) => row.id).sort()).toEqual(["cus-1", "pub-1", "pub-2"]));
    act(() => hook.result.current.setExistingField({ rowId: "pub-1", patch: { name: "Renamed" } }));
    await act(async () => { await hook.result.current.replaceToken(requireRow(hook, "pub-1")); });
    expect(requireRow(hook, "pub-1").name).toBe("Renamed");
    expect(requireRow(hook, "pub-2").name).toBe("Backup key");
    expect(rows(hook).filter((row) => row.kind === "publish").map((row) => row.id)).toEqual(["pub-1", "pub-2"]);
  });
});

describe("access-token custom replace and blank add form", () => {
  it("replaces one custom credential in place, keeps its sibling, and seeds a blank username when the server saved none", async () => {
    const hook = await loaded({ custom: [customCredential(), customCredential({ id: "cus-9", label: "Second API", usedByThisSite: false })] });
    vi.mocked(hook.port.custom.update).mockImplementationOnce(async ({ id, input }) => {
      const { usedBy: _usedBy, usedByThisSite: _usedByThisSite, username: _username, ...metadata } = customCredential({ id, label: input.label ?? "Example API", username: "unused" });
      return metadata;
    });
    act(() => hook.result.current.setExistingField({ rowId: "cus-1", patch: { name: "Renamed API", username: "typed-user" } }));
    await act(async () => { await hook.result.current.replaceToken(requireRow(hook, "cus-1")); });
    expect(rowState(hook, "cus-1")).toMatchObject({ name: "Renamed API", username: "", error: null });
    expect(requireRow(hook, "cus-1").name).toBe("Renamed API");
    expect(requireRow(hook, "cus-9")).toMatchObject({ name: "Second API", usedByThisSite: false });
  });

  it("reports the required-token error for Save on a provider whose add form was never filled, without calling the port", async () => {
    const hook = await loaded();
    hook.deps.credentialDraftError = ({ value }, options) => (options?.required && value === "" ? "token required" : null);
    act(() => hook.result.current.openAddForm(HOST));
    await act(async () => { await hook.result.current.createToken(SOURCE); });
    expect(hook.port.sourceControl.create).not.toHaveBeenCalled();
    expect(addForm(hook, "source-control", "source")).toMatchObject({ name: "", token: "", saving: false, error: "token required" });
  });
});

describe("access-token saves issued before the provider catalogs settle", () => {
  /** Every store has loaded but the source-control catalog is still in flight, so no row list exists yet. */
  async function beforeCatalogs() {
    let releaseCatalog: (providers: Array<{ id: string; label: string }>) => void = () => {};
    const hook = setup({ pendingSourceProviders: new Promise((resolve) => { releaseCatalog = resolve; }) });
    await waitFor(() => expect(hook.port.custom.list).toHaveBeenCalled());
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    expect(hook.result.current.groups).toBeUndefined();
    return { hook, releaseCatalog: () => act(async () => { releaseCatalog([{ id: "source", label: "Source" }]); }) };
  }
  const hostRow: AccessTokenRow = { kind: "publish", providerId: "host", id: "pub-1", name: "Main host key", rawLabel: "Main host key", isDefault: true, createdAt: "2026-01-01", updatedAt: "2026-01-01", worksFor: ["host"] };
  const customRow: AccessTokenRow = { kind: "custom", providerId: "cus-1", id: "cus-1", name: "Example API", rawLabel: "Example API", isDefault: false, createdAt: "2026-01-01", updatedAt: "2026-01-01", scope: "site", category: "general", baseUrl: "https://api.example.test", worksFor: [] };

  it("leaves a hosting create's duplicate-name check to the server, and the saved row joins the list once it loads", async () => {
    const { hook, releaseCatalog } = await beforeCatalogs();
    act(() => hook.result.current.setAddField(HOST, { name: "Main host key", token: "tok-a" }));
    await act(async () => { await hook.result.current.createToken(HOST); });
    expect(vi.mocked(hook.port.publish.create).mock.calls[0]?.[0]).toMatchObject({ label: "Main host key" });
    await releaseCatalog();
    await waitFor(() => expect(rows(hook).filter((row) => row.kind === "publish").map((row) => row.id)).toEqual(["pub-1", "pub-2"]));
  });

  it("leaves a custom create's duplicate-name check to the server", async () => {
    const { hook } = await beforeCatalogs();
    let saved = false;
    act(() => hook.result.current.setCustomAddField({ name: "Example API", token: "tok-a", baseUrl: "https://api.example.test" }));
    await act(async () => { saved = await hook.result.current.createCustomCredential(); });
    expect(saved).toBe(true);
    expect(vi.mocked(hook.port.custom.create).mock.calls[0]?.[0]).toMatchObject({ scope: "site", label: "Example API" });
  });

  it("sends a hosting replace to the server", async () => {
    const { hook } = await beforeCatalogs();
    await act(async () => { await hook.result.current.replaceToken(hostRow); });
    expect(hook.port.publish.update).toHaveBeenCalledWith({ id: "pub-1", input: { connection: { token: "" } } });
  });

  it("sends a custom replace to the server", async () => {
    const { hook } = await beforeCatalogs();
    await act(async () => { await hook.result.current.replaceToken(customRow); });
    expect(vi.mocked(hook.port.custom.update).mock.calls[0]?.[0]).toMatchObject({ id: "cus-1" });
  });
});

describe("access-token custom saves on an inventory that is not loaded", () => {
  it("makes a custom credential created after the inventory failed to load its only custom row", async () => {
    const hook = setup({ failingList: "custom" });
    await waitFor(() => expect(hook.result.current.groups?.map((group) => group.info.providerId).sort()).toEqual(["host", "source"]));
    let saved = false;
    act(() => hook.result.current.setCustomAddField({ name: "Mail", token: "tok-a", baseUrl: "https://mail.example.test" }));
    await act(async () => { saved = await hook.result.current.createCustomCredential(); });
    expect(saved).toBe(true);
    expect(rows(hook).filter((row) => row.kind === "custom").map((row) => row.id)).toEqual(["cus-2"]);
  });

  it("updates a retained custom credential and keeps its stale marker when a reload fails during replacement", async () => {
    const onRefresh: { current: (() => void) | null } = { current: null };
    const hook = await loaded({ onRefresh });
    const answer = customCredential({ id: "cus-1", label: "Example API v2" });
    let release: (value: typeof answer) => void = () => {};
    vi.mocked(hook.port.custom.update).mockImplementationOnce((() => new Promise((resolve) => { release = resolve; })) as never);
    act(() => hook.result.current.setExistingField({ rowId: "cus-1", patch: { name: "Example API v2", token: "tok-a" } }));
    const pending = hook.result.current.replaceToken(requireRow(hook, "cus-1"));
    vi.mocked(hook.port.custom.list).mockRejectedValue(new Error("vault locked"));
    await act(async () => { onRefresh.current!(); });
    await waitFor(() => expect(hook.result.current.loadError).toBe("Couldn't load saved access tokens: vault locked|t(Could not confirm the credential status. Refresh the page and try again.)"));
    await act(async () => { release(answer); await pending; });
    expect(hook.port.custom.update).toHaveBeenCalledWith({ id: "cus-1", input: { label: "Example API v2", connection: { token: "tok-a" } } });
    expect(rows(hook).map((row) => row.id).sort()).toEqual(["cus-1", "pub-1"]);
    expect(requireRow(hook, "cus-1").name).toBe("Example API v2");
    expect(hook.result.current.groups?.find(group => group.info.kind === "custom")?.stale).toBe(true);
  });
});

describe("access-token commands with an unavailable initial inventory", () => {
  it.each([
    { store: "publish", ref: HOST, id: "pub-2", ids: ["cus-1", "pub-2"],
      input: { label: "Rescued", connection: { token: "tok-rescue" }, worksFor: ["host"] } },
    { store: "sourceControl", ref: SOURCE, id: "src-2", ids: ["cus-1", "pub-1", "src-2"],
      input: { label: "Rescued", connection: { token: "tok-rescue" } } },
  ] as const)("seeds the $store inventory from a confirmed create after its initial read failed", async ({ store, ref, id, ids, input }) => {
    const hook = setup({ failingList: store });
    await waitFor(() => expect(hook.result.current.loadError).toBe(`Couldn't load saved access tokens: ${store} forbidden|t(Could not confirm the credential status. Refresh the page and try again.)`));
    expect(rows(hook).map(row => row.id)).not.toContain(id);
    act(() => hook.result.current.setAddField(ref, { name: " Rescued ", token: "tok-rescue", worksFor: ["host"] }));
    await act(async () => { await hook.result.current.createToken(ref); });

    expect(vi.mocked(hook.port[store].create).mock.calls).toEqual([[input]]);
    expect(rows(hook).map(row => row.id).sort()).toEqual([...ids]);
    expect(requireRow(hook, id).name).toBe("Rescued");
    expect(addForm(hook, ref.kind, ref.providerId)).toMatchObject({
      visible: false, name: "", token: "", saving: false, error: null,
    });
    expect(requireRow(hook, "cus-1").name).toBe("Example API");
  });

  it("reconciles a hosting promotion with no initial inventory through an empty metadata list", async () => {
    const hook = setup({ failingList: "publish" });
    await waitFor(() => expect(hook.result.current.loadError).toBe("Couldn't load saved access tokens: publish forbidden|t(Could not confirm the credential status. Refresh the page and try again.)"));
    const row: AccessTokenRow = {
      kind: "publish", providerId: "host", id: "pub-1", name: "Main host key", rawLabel: "Main host key",
      isDefault: false, createdAt: "2026-01-01", updatedAt: "2026-01-01", worksFor: ["host"],
    };
    const promoted = publishCredential({ isDefault: true });
    const reconciled = { credentials: [promoted], executionMode: "hosted-api-only" as const };
    let release!: (value: typeof reconciled) => void;
    const reread = new Promise<typeof reconciled>(resolve => { release = resolve; });
    vi.mocked(hook.port.publish.update).mockResolvedValueOnce(promoted);
    vi.mocked(hook.port.publish.list).mockReturnValueOnce(reread);
    vi.mocked(hook.deps.withPromotedDefault).mockImplementation(({ credentials, promoted }) =>
      credentials.map(item => ({ ...item, isDefault: item.id === promoted.id })));

    let pending!: Promise<void>;
    act(() => { pending = hook.result.current.makeDefault(row); });
    await waitFor(() => expect(hook.deps.withPromotedDefault).toHaveBeenCalledWith({ credentials: [], promoted }));
    expect(hook.port.publish.update).toHaveBeenCalledExactlyOnceWith({ id: "pub-1", input: { isDefault: true } });
    expect(rows(hook).map(row => row.id)).toEqual(["cus-1"]);
    await act(async () => { release(reconciled); await pending; });
    expect(rows(hook).map(row => row.id).sort()).toEqual(["cus-1", "pub-1"]);
    expect(requireRow(hook, "pub-1")).toMatchObject({ name: "Main host key", isDefault: true });
    expect(rowState(hook, "pub-1")).toMatchObject({ saving: false, error: null });
  });

  it("reconciles a source-control promotion with no initial inventory through an empty metadata list", async () => {
    const hook = setup({ failingList: "sourceControl" });
    await waitFor(() => expect(hook.result.current.loadError).toBe("Couldn't load saved access tokens: sourceControl forbidden|t(Could not confirm the credential status. Refresh the page and try again.)"));
    const row: AccessTokenRow = {
      kind: "source-control", providerId: "source", id: "src-1", name: "Source key", rawLabel: "Source key",
      isDefault: false, createdAt: "2026-01-01", updatedAt: "2026-01-01",
    };
    const promoted = sourceCredential({ isDefault: true });
    const reconciled = { credentials: [promoted] };
    let release!: (value: typeof reconciled) => void;
    const reread = new Promise<typeof reconciled>(resolve => { release = resolve; });
    vi.mocked(hook.port.sourceControl.update).mockResolvedValueOnce(promoted);
    vi.mocked(hook.port.sourceControl.list).mockReturnValueOnce(reread);
    vi.mocked(hook.deps.withPromotedDefault).mockImplementation(({ credentials, promoted }) =>
      credentials.map(item => ({ ...item, isDefault: item.id === promoted.id })));

    let pending!: Promise<void>;
    act(() => { pending = hook.result.current.makeDefault(row); });
    await waitFor(() => expect(hook.deps.withPromotedDefault).toHaveBeenCalledWith({ credentials: [], promoted }));
    expect(hook.port.sourceControl.update).toHaveBeenCalledExactlyOnceWith({ id: "src-1", input: { isDefault: true } });
    expect(rows(hook).map(row => row.id).sort()).toEqual(["cus-1", "pub-1"]);
    await act(async () => { release(reconciled); await pending; });
    expect(rows(hook).map(row => row.id).sort()).toEqual(["cus-1", "pub-1", "src-1"]);
    expect(requireRow(hook, "src-1")).toMatchObject({ name: "Source key", isDefault: true });
    expect(rowState(hook, "src-1")).toMatchObject({ saving: false, error: null });
  });

  it("does not invent custom inventory membership from a replacement before a successful inventory read", async () => {
    const onRefresh: { current: (() => void) | null } = { current: null };
    const hook = setup({ failingList: "custom", onRefresh });
    await waitFor(() => expect(hook.result.current.loadError).toBe("Couldn't load saved access tokens: custom forbidden|t(Could not confirm the credential status. Refresh the page and try again.)"));
    const row: AccessTokenRow = {
      kind: "custom", providerId: "cus-1", id: "cus-1", name: "Example API", rawLabel: "Example API",
      isDefault: false, createdAt: "2026-01-01", updatedAt: "2026-01-01", scope: "site", worksFor: [],
    };
    // The injected host readiness policy allows metadata-only updates from an imported row.
    // A PUT response has no attachment inventory, so it must not fabricate membership or usage.
    await act(async () => { await hook.result.current.replaceToken(row); });
    expect(hook.port.custom.update).toHaveBeenCalledExactlyOnceWith({ id: "cus-1", input: {} });
    expect(rows(hook).map(row => row.id)).toEqual(["pub-1"]);

    vi.mocked(hook.port.custom.list).mockResolvedValue({ credentials: [customCredential({
      username: "saved-user", usedBy: ["other-site"], usedByThisSite: false,
    })] });
    await act(async () => { onRefresh.current!(); });
    await waitFor(() => expect(rows(hook).map(row => row.id).sort()).toEqual(["cus-1", "pub-1"]));
    expect(requireRow(hook, "cus-1")).toMatchObject({
      name: "Example API", username: "saved-user", usedBy: ["other-site"], usedByThisSite: false,
    });
    expect(rowState(hook, "cus-1")).toMatchObject({ username: "saved-user", saving: false, error: null });
    expect(hook.result.current.loadError).toBeNull();
  });
});

describe("access-token stores seeded from a host query binding", () => {
  it("keeps every store unseeded while the binding reports a settled status without data, and seeds each once its data arrives", async () => {
    // The injected binding's contract is `{ data: T | undefined; status: string }`: a host binding may
    // report a non-loading, non-error status (here "idle") before any data exists.
    const answers = new Map<string, { data: unknown; status: string; error: unknown }>();
    const useHostQuery = (<T,>({ key }: { key: readonly string[]; fetch: () => Promise<T> }) =>
      (answers.get(key[1]!) ?? { data: undefined, status: "idle", error: null }) as { data: T | undefined; status: string; error: unknown });
    const hook = setup({ useFetchQuery: useHostQuery });
    expect(hook.result.current.groups).toBeUndefined();
    expect(hook.result.current.loadError).toBeNull();
    answers.set("publish-credentials", { data: { credentials: [publishCredential()] }, status: "success", error: null });
    answers.set("source-control-credentials", { data: { credentials: [sourceCredential()] }, status: "success", error: null });
    hook.rerender();
    // The custom store is still unseeded, so no row list exists yet.
    expect(hook.result.current.groups).toBeUndefined();
    answers.set("custom-credentials", { data: { credentials: [customCredential()] }, status: "success", error: null });
    hook.rerender();
    await waitFor(() => expect(rows(hook).map((row) => row.id).sort()).toEqual(["cus-1", "pub-1", "src-1"]));
  });
});
