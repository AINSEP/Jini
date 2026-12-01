import { describe, expect, it, vi } from "vitest";
import { ToolInputError } from "@jini-ai/core";
import { createPublishContentFromTool, type PublishToolDeps, type PublishToolHost } from "../publish-tool.js";
import { applyPublishCriteria, parsePublishContentToolInput, preparePublishConfirmation, toPublishReportRows, type PublishContentOutcomeRow, type PublishContentReport } from "../ui/index.js";
import { TEST_POLICY } from "../ui/__tests__/test-policy.js";

/** @file The autonomous publish tool through its factory with fake ports: no network, no repo, no registry.
 *  Every host value is injected; the real neutral ui functions run under the neutral test policy. */

type P = Record<string, never>;
const CAPABILITY = "cap.publish";
const BASE_URL = "https://live.example";
const peerRow = (id: string, over: Record<string, unknown> = {}) => ({ workspaceId: "ws", id, label: id, baseUrl: BASE_URL, remoteWorkspaceId: "r", sealed: null, masked: null, aadVersion: 1, updatedAt: "2026-01-01T00:00:00.000Z", ...over });

function row(entityType: string, entityId: string, outcome: PublishContentOutcomeRow["outcome"] = "created", extra: Partial<PublishContentOutcomeRow> = {}): PublishContentOutcomeRow {
  return { entityType, entityId, entityLabel: entityId, outcome, writes: ["created", "applied", "forced"].includes(outcome), reason: null, ...extra };
}
const report = (...rows: PublishContentOutcomeRow[]): PublishContentReport => ({ refused: false, rows } as unknown as PublishContentReport);

interface Setup { peers?: unknown[]; mode?: string; planRows?: PublishContentOutcomeRow[]; executeReport?: unknown; omitReport?: boolean; extraItemNames?: Record<string, string[]>; notSupported?: { entityType: string; count: number }[]; liveCanOverwrite?: boolean; failConfirmation?: { cause: unknown } }
function setup(options: Setup = {}) {
  const calls = { plan: [] as unknown[], confirm: [] as unknown[], execute: [] as unknown[], credential: [] as unknown[] };
  const rows = options.planRows ?? [row("page", "a"), row("page", "b")];
  let lastKept = rows;
  const deps = {
    workspaceId: "ws", clock: { now: () => new Date(0) }, idGen: { newId: () => "id" },
    publishContentPeerRepo: { listByWorkspace: async () => options.peers ?? [peerRow("peer-1")] },
    publishContentPeerHttpClient: { send: async () => ({ status: 200, headers: {}, bodyText: "{}" }) },
  } as unknown as PublishToolDeps<P>;
  const host: PublishToolHost<PublishToolDeps<P>, P> = {
    resolveRuntimeMode: () => options.mode ?? "local",
    resolveCredential: async required => { calls.credential.push(required.input); return { id: required.input.id, label: "Live", baseUrl: BASE_URL, remoteWorkspaceId: "r", apiKey: "k" }; },
    planPublishToPeer: (async (required: { deps: unknown }, selection: { selectedEntityKeys?: string[]; overwriteEntityKeys?: string[] } = {}) => {
      calls.plan.push(selection);
      const keys = selection.selectedEntityKeys;
      const kept = keys ? rows.filter(r => keys.includes(`${r.entityType}:${r.entityId}`) || !r.writes) : rows;
      lastKept = kept;
      return { planId: "plan-1", planHash: "hash-1", bundleId: "bundle-1", liveCanOverwrite: options.liveCanOverwrite ?? true, notSupportedByLive: options.notSupported ?? [],
        publicUrls: Object.fromEntries(rows.map(r => [`${r.entityType}:${r.entityId}`, `${BASE_URL}/${r.entityId}`])),
        itemNames: { ...Object.fromEntries(rows.map(r => [`${r.entityType}:${r.entityId}`, [`Name ${r.entityId}`]])), ...options.extraItemNames },
        details: { ...report(...kept), refused: false }, ...(selection.overwriteEntityKeys ? { overwriteEntityKeys: selection.overwriteEntityKeys } : {}) };
    }) as never,
    peerTransport: {
      confirmPeerImport: (async (required: { required: unknown }) => { calls.confirm.push(required.required); return { confirmationToken: "token-1" }; }) as never,
      executePeerImport: (async (required: { required: unknown }) => { calls.execute.push(required.required); return { runId: "run-1", verificationProblems: [], ...(options.omitReport ? {} : { report: "executeReport" in options ? options.executeReport : report(...lastKept) }) }; }) as never,
    },
    ui: {
      toPublishReportRows: (required, optional) => toPublishReportRows({ ...required, policy: TEST_POLICY }, optional),
      applyPublishCriteria: required => applyPublishCriteria({ ...required, typeAliases: { pages: "page" } }),
      parsePublishContentToolInput: required => parsePublishContentToolInput({ ...required, capabilityId: CAPABILITY }),
      preparePublishConfirmation: required => {
        if (options.failConfirmation) throw options.failConfirmation.cause;
        return preparePublishConfirmation({ ...required, driftMessage: "drifted" });
      },
    },
    criteriaCapabilityId: CAPABILITY,
  };
  const publish = createPublishContentFromTool<PublishToolDeps<P>, P>({ host });
  return { calls, host, deps,
    run: (input: Record<string, unknown> = {}) => publish({ deps, principalId: "user-1" }, input) as Promise<any> };
}

describe("publishContentFromTool", () => {
  it("plans, confirms and executes every row, reporting what actually landed", async () => {
    const t = setup();
    const result = await t.run();
    expect(result.published.map((r: { entityKey: string }) => r.entityKey)).toEqual(["page:a", "page:b"]);
    expect(result.published[0]).toMatchObject({ outcome: "created", publicUrl: `${BASE_URL}/a` });
    expect(result.message).toBe(`Published 2 items to ${BASE_URL}. Skipped 0.`);
    expect(result.runId).toBe("run-1");
    expect(t.calls.confirm).toEqual([{ planId: "plan-1", planHash: "hash-1" }]);
    expect(t.calls.execute).toEqual([{ bundleId: "bundle-1", confirmationToken: "token-1" }]);
  });

  it("refuses with the live-site error before touching any port when the host says it is the live site", async () => {
    const t = setup({ mode: "production" });
    await expect(t.run()).rejects.toMatchObject({ message: expect.stringContaining("This is the live site") });
    expect(t.calls.credential).toEqual([]);
  });

  it("narrows to the requested types and names the excluded rows, re-planning with exactly those keys", async () => {
    const t = setup({ planRows: [row("page", "a"), row("post", "p")] });
    const result = await t.run({ types: ["pages"] });
    expect(result.published.map((r: { entityKey: string }) => r.entityKey)).toEqual(["page:a"]);
    expect(result.skipped).toEqual([{ entityKey: "post:p", title: "p", reason: "Excluded by the requested selection." }]);
    expect(t.calls.plan.at(-1)).toEqual({ selectedEntityKeys: ["page:a"] });
  });

  it("publishes nothing, and never confirms or executes, when the selection matches no row", async () => {
    const t = setup();
    const result = await t.run({ items: ["nothing-matches"] });
    expect(result.published).toEqual([]);
    expect(result.unmatchedItems).toEqual(["nothing-matches"]);
    expect(result.message).toMatch(/^Published nothing\./);
    // Never re-stage an empty bundle on live: the one initial plan is the only plan.
    expect(t.calls.plan).toHaveLength(1);
    expect(t.calls.confirm).toEqual([]);
    expect(t.calls.execute).toEqual([]);
  });

  it("rejects malformed filters with exact copy and re-prefixes the parser's capability errors with the tool id", async () => {
    const t = setup();
    await expect(t.run({ types: "page" })).rejects.toThrow("'types' must be an array of at most 1000 non-empty strings.");
    await expect(t.run({ excludeItems: [" "] })).rejects.toThrow("'excludeItems' must be an array of at most 1000 non-empty strings.");
    await expect(t.run({ overwrite: "yes" })).rejects.toThrow("publish_content_publish: 'overwrite' must be a boolean");
    await expect(t.run({ types: ["page"], overwrite: 1 })).rejects.toBeInstanceOf(ToolInputError);
  });

  it("chooses the destination: explicit id, the single saved one, the connected one, else refuses with guidance", async () => {
    const explicit = setup(); await explicit.run({ peerId: "peer-9" });
    expect(explicit.calls.credential).toEqual([{ workspaceId: "ws", id: "peer-9" }]);
    const one = setup({ peers: [peerRow("only", { sealed: {} })] }); await one.run();
    expect(one.calls.credential).toEqual([{ workspaceId: "ws", id: "only" }]);
    const connected = setup({ peers: [peerRow("keyed", { sealed: {} }), peerRow("linked")] }); await connected.run();
    expect(connected.calls.credential).toEqual([{ workspaceId: "ws", id: "linked" }]);
    await expect(setup({ peers: [] }).run()).rejects.toThrow("No live destination is connected. Connect this computer with publish_content_connect, then publish again.");
    await expect(setup({ peers: [peerRow("a", { sealed: {} }), peerRow("b", { sealed: {} })] }).run()).rejects.toThrow("Several destinations are saved. Choose a peerId before publishing.");
    await expect(setup().run({ peerId: " " })).rejects.toThrow("'peerId' must be a non-empty string.");
  });

  it("never calls a race-time conflict published", async () => {
    const t = setup({ executeReport: report(row("page", "a"), row("page", "b", "conflict", { reason: "Concurrent edit on live." })) });
    const result = await t.run();
    expect(result.published.map((r: { entityKey: string }) => r.entityKey)).toEqual(["page:a"]);
    expect(result.skipped.map((r: { entityKey: string }) => r.entityKey)).toEqual(["page:b"]);
  });

  it("reports uncertainty, not success, when an old live build returns no per-item report", async () => {
    const t = setup({ omitReport: true });
    const result = await t.run();
    expect(result.published).toEqual([]);
    expect(result.unverified.map((r: { entityKey: string }) => r.entityKey)).toEqual(["page:a", "page:b"]);
    expect(result.runId).toBe("run-1");
    expect(result.message).toMatch(/^The publish run completed, but this live site's version did not return per-item results\./);
  });

  it.each([null, false, "report", []])("refuses remote report %j as missing", async remote => {
    await expect(setup({ executeReport: remote }).run()).rejects.toThrow("The live site returned no publish report.");
  });

  it.each([
    [{ refused: false }],
    [{ refused: false, rows: [row("page", "a", "created", { writes: false })] }],
    [{ refused: false, rows: [row("page", "a", "unchanged", { writes: true })] }],
    [{ refused: false, rows: [{ entityType: 1 }] }],
  ])("refuses malformed remote report %j", async remote => {
    await expect(setup({ executeReport: remote }).run()).rejects.toThrow("The live site returned an invalid publish report.");
  });

  it("surfaces the live site's own refusal reason", async () => {
    await expect(setup({ executeReport: { refused: true, refusalReason: "Not today.", rows: [] } }).run()).rejects.toThrow("Not today.");
  });

  it("returns source items the live build cannot hold as skipped, blocked rows", async () => {
    const t = setup({ planRows: [row("page", "a")], extraItemNames: { "widget:w": ["Widget W"] }, notSupported: [{ entityType: "widget", count: 1 }] });
    const result = await t.run();
    expect(result.notSupportedByLive).toEqual([{ entityType: "widget", count: 1 }]);
    expect(result.skipped).toEqual([{ entityKey: "widget:w", title: "Widget W", reason: "The live site's build does not support this kind of content yet." }]);
  });

  it("refuses an overwrite selection while the live site cannot overwrite", async () => {
    const t = setup({ planRows: [row("page", "a", "conflict", { canOverwrite: true })], liveCanOverwrite: false });
    await expect(t.run({ overwrite: true })).rejects.toThrow("The live site cannot overwrite content yet. Update it before trying again.");
    expect(t.calls.execute).toEqual([]);
  });
});

it("refuses a replan that did not actually turn the selected conflict into a forced write", async () => {
  const t = setup({ planRows: [row("page", "a", "conflict", { canOverwrite: true, reason: "Edited on live." })] });
  await expect(t.run({ overwrite: true })).rejects.toThrow(new ToolInputError({
    message: "The live site changed while publishing was being planned. Check the list again.",
  }));
  expect(t.calls.plan.at(-1)).toEqual({ overwriteEntityKeys: ["page:a"] });
  expect(t.calls.confirm).toEqual([]);
  expect(t.calls.execute).toEqual([]);
});

it.each([
  { cause: new Error("the selected rows changed"), expected: "the selected rows changed" },
  { cause: "unexpected refusal", expected: "Could not plan this publish." },
])("converts confirmation failures to actionable tool input errors ($expected)", async ({ cause, expected }) => {
  const t = setup({ failConfirmation: { cause } });
  await expect(t.run()).rejects.toThrow(new ToolInputError({ message: expected }));
  expect(t.calls.confirm).toEqual([]);
  expect(t.calls.execute).toEqual([]);
});

it('honors exclusions while preserving unchanged rows in the completed result', async () => {
  const t = setup({ planRows: [row('page', 'a'), row('page', 'b'), row('page', 'same', 'unchanged')] });
  const result = await t.run({ excludeItems: ['Name b'] });
  expect(result.published).toEqual([{ entityKey: 'page:a', title: 'a', outcome: 'created', publicUrl: `${BASE_URL}/a` }]);
  expect(result.skipped).toEqual([{ entityKey: 'page:b', title: 'b', reason: 'Excluded by the requested selection.' }]);
  expect(result.unchanged).toEqual([{ entityKey: 'page:same', title: 'same' }]);
  expect(result.message).toBe(`Published 1 item to ${BASE_URL}. Skipped 1.`);
});

it('includes skipped conflicts in a legacy result without pretending they were published', async () => {
  const t = setup({ omitReport: true, planRows: [row('page', 'a'), row('page', 'clash', 'conflict', { reason: 'Edited on live' })] });
  const result = await t.run();
  expect(result.published).toEqual([]);
  expect(result.skipped).toEqual([{ entityKey: 'page:clash', title: 'clash', reason: 'Edited on live' }]);
  expect('unverified' in result && result.unverified).toEqual([{ entityKey: 'page:a', title: 'a', publicUrl: `${BASE_URL}/a` }]);
});

it.each([
  { cause: 'bad criteria', expected: 'Invalid publish selection.' },
  { cause: new Error('Host criteria refused'), expected: 'Host criteria refused' },
])('preserves safe parser failures ($expected) before resolving any credential', async ({ cause, expected }) => {
  const t = setup();
  const publish = createPublishContentFromTool<PublishToolDeps<P>, P>({ host: { ...t.host, ui: { ...t.host.ui,
    parsePublishContentToolInput: () => { throw cause; } } } });
  await expect(publish({ deps: t.deps, principalId: 'user-1' })).rejects.toThrow(new ToolInputError({ message: expected }));
  expect(t.calls.credential).toEqual([]);
});

it('supplies generic refusal copy when a live report refuses without a reason', async () => {
  const t = setup({ executeReport: { refused: true, rows: [] } });
  await expect(t.run()).rejects.toThrow('The live site refused this publish.');
});

it.each(['planId', 'planHash'] as const)('refuses a malformed live %s before confirming or executing', async field => {
  const t = setup();
  const original = t.host.planPublishToPeer;
  const planPublishToPeer: typeof original = async (...args) => ({ ...await original(...args), [field]: null }) as Awaited<ReturnType<typeof original>>;
  const publish = createPublishContentFromTool<PublishToolDeps<P>, P>({ host: { ...t.host, planPublishToPeer } });
  await expect(publish({ deps: t.deps, principalId: 'user-1' })).rejects.toThrow('The live site returned an invalid publish plan.');
  expect(t.calls.confirm).toEqual([]);
  expect(t.calls.execute).toEqual([]);
});

it('uses host content deps, audit context and the confirmed URL map for a successful write', async () => {
  const t = setup({ planRows: [row('page', 'a')] });
  const contentDeps = { workspaceId: 'host-space', ports: {}, clock: { nowMs: () => 50 }, idGen: { newId: () => 'host-id' } };
  const makePublishContentDeps = vi.fn(() => contentDeps);
  const publishHistoryStore = { recordSuccess: vi.fn(async () => {}) };
  const original = t.host.planPublishToPeer;
  const planPublishToPeer: typeof original = async (required, selection) => {
    expect(required.deps.publishContentDeps).toBe(contentDeps);
    expect(required.peer.publishHistory).toEqual({ store: publishHistoryStore, workspaceId: 'ws', clock: t.deps.clock, triggeredBy: 'agent_tool' });
    return original(required, selection);
  };
  const host = { ...t.host, planPublishToPeer, ui: { ...t.host.ui, preparePublishConfirmation: async (required: Parameters<typeof t.host.ui.preparePublishConfirmation>[0]) =>
    ({ ...required.plan, publicUrls: { 'page:a': 'https://canonical.example/a' } }) } };
  const publish = createPublishContentFromTool<PublishToolDeps<P>, P>({ host });
  const result = await publish({ deps: { ...t.deps, makePublishContentDeps, publishHistoryStore }, principalId: 'user-1' });
  expect(makePublishContentDeps).toHaveBeenCalledExactlyOnceWith();
  expect(result.published).toEqual([{ entityKey: 'page:a', title: 'a', outcome: 'created', publicUrl: 'https://canonical.example/a' }]);
});

it.each([true, false])('carries explicitly selected overwrite keys from a consistent replan through execution (legacy: %s)', async legacy => {
  const forced = row('page', 'a', 'forced', { canOverwrite: false, reason: 'Explicit overwrite' });
  const t = setup({ planRows: [row('page', 'a', 'conflict', { canOverwrite: true })], executeReport: report(forced), omitReport: legacy });
  const original = t.host.planPublishToPeer;
  const planPublishToPeer: typeof original = async (required, selection) => {
    const planned = await original(required, selection);
    return selection?.overwriteEntityKeys?.length ? { ...planned, details: report(forced) } : planned;
  };
  const publish = createPublishContentFromTool<PublishToolDeps<P>, P>({ host: { ...t.host, planPublishToPeer } });
  const result = await publish({ deps: t.deps, principalId: 'user-1' }, { overwrite: true });
  expect(t.calls.plan).toEqual([{}, { overwriteEntityKeys: ['page:a'] }]);
  expect(t.calls.confirm).toEqual([{ planId: 'plan-1', planHash: 'hash-1' }]);
  expect(t.calls.execute).toEqual([{ bundleId: 'bundle-1', confirmationToken: 'token-1', overwriteEntityKeys: ['page:a'] }]);
  if (legacy) {
    expect(result.published).toEqual([]);
    expect('unverified' in result && result.unverified).toEqual([{ entityKey: 'page:a', title: 'a', publicUrl: `${BASE_URL}/a` }]);
  } else expect(result.published).toEqual([{ entityKey: 'page:a', title: 'a', outcome: 'forced', publicUrl: `${BASE_URL}/a` }]);
  expect(result.skipped).toEqual([]);
});

it('handles absent item names and public URLs and a confirmation projection without optional extensions', async () => {
  const t = setup({ planRows: [row('page', 'a')] });
  const original = t.host.planPublishToPeer;
  const planPublishToPeer: typeof original = async (...args) => ({ ...await original(...args), itemNames: {}, publicUrls: {} });
  const prepare: typeof t.host.ui.preparePublishConfirmation = async ({ plan }) => ({
    planId: plan.planId, planHash: plan.planHash, bundleId: plan.bundleId, details: plan.details, liveCanOverwrite: plan.liveCanOverwrite, overwriteEntityKeys: [],
  });
  const publish = createPublishContentFromTool<PublishToolDeps<P>, P>({ host: { ...t.host, planPublishToPeer,
    ui: { ...t.host.ui, preparePublishConfirmation: prepare } } });
  const result = await publish({ deps: { ...t.deps, publishContentPorts: {} }, principalId: 'user-1' }, { items: ['page:a'] });
  expect(result.published).toEqual([{ entityKey: 'page:a', title: 'a', outcome: 'created', publicUrl: null }]);
  expect('notSupportedByLive' in result && result.notSupportedByLive).toEqual([]);
  expect(result.unmatchedItems).toEqual([]);
  expect(t.calls.execute).toEqual([{ bundleId: 'bundle-1', confirmationToken: 'token-1' }]);
});

it('retains unsupported items without a supplied human name as skipped source items', async () => {
  const t = setup({ planRows: [row('page', 'a')], extraItemNames: { 'widget:w': [] }, notSupported: [{ entityType: 'widget', count: 1 }] });
  const result = await t.run();
  expect(result.skipped).toEqual([{ entityKey: 'widget:w', title: 'w', reason: "The live site's build does not support this kind of content yet." }]);
  expect(result.published).toEqual([{ entityKey: 'page:a', title: 'a', outcome: 'created', publicUrl: `${BASE_URL}/a` }]);
});

it.each([true, false])('supplies safe skipped-item copy for a host row without a reason (legacy: %s)', async legacy => {
  const t = setup({ planRows: [row('page', 'a'), row('page', 'clash', 'conflict'), row('page', 'excluded', 'blocked')] });
  const originalPlan = t.host.planPublishToPeer;
  const planPublishToPeer: typeof originalPlan = async (...args) => ({ ...await originalPlan(...args), publicUrls: {} });
  const originalExecute = t.host.peerTransport.executePeerImport;
  const executePeerImport: typeof originalExecute = async args => {
    await originalExecute(args);
    return { runId: 'run-without-metadata', ...(legacy ? {} : { report: report(row('page', 'a'), row('page', 'clash', 'conflict')) }) };
  };
  const project: typeof t.host.ui.toPublishReportRows = (required, optional) => t.host.ui.toPublishReportRows(required, optional)
    .map(row => ({ ...row, reason: null }));
  const publish = createPublishContentFromTool<PublishToolDeps<P>, P>({ host: { ...t.host, planPublishToPeer,
    peerTransport: { ...t.host.peerTransport, executePeerImport }, ui: { ...t.host.ui, toPublishReportRows: project } } });
  const result = await publish({ deps: t.deps, principalId: 'user-1' }, { excludeItems: ['page:excluded'] });
  expect(result.skipped).toEqual([{ entityKey: 'page:clash', title: 'clash', reason: 'The live site skipped this item.' }]);
  expect(result.verificationProblems).toEqual([]);
  expect(result.runId).toBe('run-without-metadata');
  if (legacy) {
    expect(result.published).toEqual([]);
    expect('unverified' in result && result.unverified).toEqual([{ entityKey: 'page:a', title: 'a', publicUrl: null }]);
  } else expect(result.published).toEqual([{ entityKey: 'page:a', title: 'a', outcome: 'created', publicUrl: null }]);
});
