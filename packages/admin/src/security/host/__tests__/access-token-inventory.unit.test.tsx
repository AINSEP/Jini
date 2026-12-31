// @vitest-environment jsdom
import { act, waitFor } from "../../../__tests__/fetch-query-support.js";
import { describe, expect, it, vi } from "vitest";
import type { AccessTokensArgs } from "../hooks/use-access-tokens.hooks.js";
import {
  publishCredential, customCredential, sourceCredential, setup, rows, rowState, addForm, requireRow, loaded, HOST, SOURCE, promote,
} from "./access-token-fixtures.js";
import type { AdminCustomCredentialSummary } from "../../api/security-api.types.js";
import { accessTokenDuplicateNameMessage, accessTokenSaveErrorMessage } from "../../security-i18n.js";
import type { AccessTokenRow } from "../../access-token-rows.js";
import { writeCredential } from "../hooks/access-token-store-operations.js";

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
