import { createAutomaticAgentPluginUse, readChatAgentPluginState } from "../../lifecycle/automatic-use.js";
import { describe, expect, it, vi } from "vitest";
import { createAutomaticPluginRuns, createScopedAutomaticPluginRuns, type AskAgentPluginChoice, type AutomaticPluginDeps, type AutomaticPluginRun } from "../automatic-agent-plugins.js";

function fixture() {
  let answer!: (value: { action: "auto" | "use" | "skip"; selected: readonly string[] }) => void;
  let opened!: () => void;
  const opening = new Promise<void>(resolve => { opened = resolve; });
  const answering = new Promise<{ action: "auto" | "use" | "skip"; selected: readonly string[] }>(resolve => { answer = resolve; });
  const preference = { mode: "ask" as const, revisionSeq: 1 };
  const publish = vi.fn(async () => {});
  const saveAuto = vi.fn<AutomaticPluginDeps["preferences"]["saveAuto"]>(async () => {});
  const list = vi.fn(async () => [{ pluginId: "synthetic", enabled: true, keywords: ["synthetic"], skills: [], mcpServerIds: [] }]);
  const askAgentPluginChoice = vi.fn(async () => { opened(); return answering; });
  const deps: AutomaticPluginDeps = {
    createAutomaticAgentPluginUse, readChatAgentPluginState,
    workspaceId: "workspace", siteTitleReady: Promise.resolve(), preferences: { mode: async () => preference.mode, snapshot: async () => ({ ...preference }), saveAuto },
    list, rank: ({ candidates }) => candidates.map(candidate => ({ ...candidate, score: 4 })), resolve: async () => ({ ok: true, promptPrefix: "Guidance" }),
    formatPluginToolPointer: () => "read guidance", warn: vi.fn(),
    catalog: [{ name: "load_agent_plugin", description: "Read guidance", sideEffects: "none", authorization: { permission: "agent_plugins.read" }, inputSchema: { type: "object" } }],
    metadata: { load_agent_plugin: { approval: { class: "read", confirmation: "direct" } } }, catalogModule: "host/catalog", derivedRisk: new Map([["load_agent_plugin", "none"]]),
    copy: { preferenceBeforeAnswer: "preference changed before answer", preferenceAfterAnswer: "preference changed after answer", loadNotes: () => ({}) },
  };
  const context: AutomaticPluginRun = { principal: { id: "owner" }, conversationId: "chat", state: { decision: null, excluded: [] }, query: "synthetic", pinned: [], signal: new AbortController().signal, emitSurface: vi.fn(async () => {}), publish };
  return { runs: createAutomaticPluginRuns({ deps, surfaces: {} as Parameters<typeof createAutomaticPluginRuns>[0]["surfaces"], askAgentPluginChoice }), deps, context, publish, saveAuto, preference, opening, answer, askAgentPluginChoice, list };
}

describe("automatic plugin run ownership", () => {
  it('uses host consent without a chat deletion surface', async () => {
    const f = fixture();
    const ask = vi.fn<AskAgentPluginChoice<undefined>>(async ({ surfaces }) => {
      expect(surfaces).toBeUndefined();
      return { action: 'use', selected: ['synthetic'] };
    });
    const runs = createScopedAutomaticPluginRuns({ deps: { ...f.deps, resolveForEntry: () => f.deps.resolve }, askAgentPluginChoice: ask });
    expect(await runs.start({ runId: 'host-consent', context: f.context })).toContain('Guidance');
    expect(ask).toHaveBeenCalledTimes(1);
  });
  it("shares one choice and preparation across simultaneous attempts on a turn", async () => {
    const f = fixture();
    const first = f.runs.start({ runId: "first", messageId: "turn", context: f.context });
    const second = f.runs.start({ runId: "second", messageId: "turn", context: f.context });
    await f.opening;
    f.answer({ action: "use", selected: ["synthetic"] });
    expect(await first).toBe(await second);
    expect(f.askAgentPluginChoice).toHaveBeenCalledTimes(1);
    expect(f.publish).toHaveBeenCalledTimes(1);
  });

  it("rejects stale consent before a preference or transcript-state commit", async () => {
    const f = fixture();
    const starting = f.runs.start({ runId: "run", context: f.context });
    const rejected = expect(starting).rejects.toThrow("preference changed after answer");
    await f.opening;
    f.preference.revisionSeq++;
    f.answer({ action: "auto", selected: ["synthetic"] });
    await rejected;
    expect(f.saveAuto).not.toHaveBeenCalled();
    expect(f.publish).not.toHaveBeenCalled();
    f.runs.forget({ runId: "run" });
  });

  it("forwards the approved revision to preference CAS and publishes no rejected consent", async () => {
    const f = fixture();
    f.saveAuto.mockImplementation(async ({ expectedRevisionSeq }) => {
      expect(expectedRevisionSeq).toBe(1);
      throw new Error("stale preference CAS");
    });
    const starting = f.runs.start({ runId: "run", context: f.context });
    const rejected = expect(starting).rejects.toThrow("stale preference CAS");
    await f.opening;
    f.answer({ action: "auto", selected: ["synthetic"] });
    await rejected;
    expect(f.publish).not.toHaveBeenCalled();
    expect(f.runs.guidanceIds({ runId: "run" })).toEqual([]);
    f.runs.forget({ runId: "run" });
  });

  it("consumes a late answer once when a retry starts", async () => {
    const f = fixture();
    const first = f.runs.start({ runId: "old", messageId: "old-turn", context: f.context });
    await f.opening;
    f.runs.forget({ runId: "old" }, { preservePending: true });
    f.answer({ action: "use", selected: ["synthetic"] });
    await first;
    await f.runs.start({ runId: "retry", messageId: "next-turn", context: f.context });
    expect(f.askAgentPluginChoice).toHaveBeenCalledTimes(1);
    await f.runs.start({ runId: "later", messageId: "later-turn", context: f.context });
    expect(f.askAgentPluginChoice).toHaveBeenCalledTimes(2);
  });

  it("refuses disposed and cross-principal attempts", async () => {
    const f = fixture();
    const first = f.runs.start({ runId: "run", messageId: "turn", context: f.context });
    await f.opening;
    await expect(f.runs.start({ runId: "other", messageId: "turn", context: { ...f.context, principal: { id: "other" } } })).rejects.toThrow("run is unavailable");
    f.answer({ action: "use", selected: ["synthetic"] });
    await first;
    f.runs.forget({ runId: "run" });
    await expect(f.runs.commit({ scope: { runId: "run", principalId: "owner", attempt: 1 }, offerId: "offer", deliveredIds: ["synthetic"] })).rejects.toThrow("run is unavailable");
  });
});

it('reads changing layouts once per logical turn and never at construction or rejoin', async () => {
  const { createScopedAutomaticPluginRuns, bindAutomaticGuidanceResolver } = await import('../automatic-agent-plugins.js');
  const f = fixture();
  let root = '/first';
  const reads: string[] = [];
  const resolve = vi.fn(async ({ workspaceLayout }: { workspaceLayout: { root: string; packages: string; revision: string } }) => ({ ok: true as const, promptPrefix: workspaceLayout.revision }));
  const runs = createScopedAutomaticPluginRuns({ deps: { ...f.deps, preferences: { ...f.deps.preferences, mode: async () => 'auto' },
    resolveForEntry: () => {
      reads.push(root);
      return bindAutomaticGuidanceResolver({ workspaceLayout: { root, packages: root + '/packages', revision: root }, resolveGuidance: resolve });
    },
  }, surfaces: {} as NonNullable<Parameters<typeof createScopedAutomaticPluginRuns>[0]['surfaces']>, askAgentPluginChoice: f.askAgentPluginChoice });
  expect(reads).toEqual([]);
  await runs.start({ runId: 'first', messageId: 'turn', context: f.context });
  root = '/second';
  await runs.start({ runId: 'retry', messageId: 'turn', context: f.context });
  expect(reads).toEqual(['/first']);
  await runs.start({ runId: 'next', messageId: 'next-turn', context: f.context });
  expect(reads).toEqual(['/first', '/second']);
  expect(resolve.mock.calls.map(([input]) => input.workspaceLayout.revision)).toEqual(['/first', '/second']);
});

it('allows inactive guidance only for explicit loading', async () => {
  const { bindAutomaticGuidanceResolver } = await import('../automatic-agent-plugins.js');
  const resolveGuidance = vi.fn(async () => ({ ok: true as const, promptPrefix: 'Guidance' }));
  const resolve = bindAutomaticGuidanceResolver({ workspaceLayout: { root: '/root', packages: '/packages' }, resolveGuidance });
  await resolve({ pluginId: 'sample' });
  await resolve({ pluginId: 'sample' }, { allowInactiveGuidance: true });
  expect(resolveGuidance.mock.calls).toEqual([
    [{ pluginRefIds: ['sample'], workspaceLayout: { root: '/root', packages: '/packages' } }, { deliveryMode: 'inject', allowInactiveGuidance: false }],
    [{ pluginRefIds: ['sample'], workspaceLayout: { root: '/root', packages: '/packages' } }, { deliveryMode: 'inject', allowInactiveGuidance: true }],
  ]);
});

it("refuses cross-principal or malformed explicit loads before reading guidance, and returns the host note for a missing plugin", async () => {
  const f = fixture();
  const deps: AutomaticPluginDeps = {
    ...f.deps, preferences: { ...f.deps.preferences, mode: async () => "auto" },
    copy: { ...f.deps.copy, loadNotes: ({ pluginId }) => ({ missing: "Install " + pluginId + " first." }) },
  };
  const runs = createAutomaticPluginRuns({ deps, surfaces: {} as Parameters<typeof createAutomaticPluginRuns>[0]["surfaces"], askAgentPluginChoice: f.askAgentPluginChoice });
  const ctx = { executionId: "load-a", run: { id: "run" }, signal: f.context.signal, principal: f.context.principal };
  await runs.start({ runId: "run", context: f.context });
  const call = (input: unknown, principal = ctx.principal) => runs.loadRegistration.handler({ ...ctx, input, principal });
  const before = f.list.mock.calls.length;
  await expect(call({ pluginId: "synthetic", path: "notes.md" })).rejects.toThrow("Only pluginId, skill and file are accepted");
  await expect(call({ pluginId: "synthetic" }, { id: "other-person" })).rejects.toThrow("Agent Plugin run is unavailable");
  expect(f.list.mock.calls).toHaveLength(before);
  await expect(call({ pluginId: "not-installed" })).resolves.toEqual({
    pluginId: "not-installed", status: "missing", guidance: "", note: "Install not-installed first.",
  });
  await expect(call({ pluginId: "synthetic", skill: "selected", file: "reference.md" })).resolves.toEqual({
    pluginId: "synthetic", status: "loaded", guidance: "Guidance",
  });
});

it("commits an offered attempt only for its owner and reuses the offered id across a duplicate request", async () => {
  const f = fixture();
  const deps: AutomaticPluginDeps = {
    ...f.deps, preferences: { ...f.deps.preferences, mode: async () => "auto" },
  };
  const runs = createAutomaticPluginRuns({ deps, surfaces: {} as Parameters<typeof createAutomaticPluginRuns>[0]["surfaces"], askAgentPluginChoice: f.askAgentPluginChoice });
  const scope = { runId: "run", principalId: "owner", attempt: 1 };
  const request = { runId: "run", context: f.context, scope, offerId: "offer-1", isAttemptLive: async () => true };
  await expect(runs.offer({ ...request, scope: { ...scope, principalId: "other" } })).rejects.toThrow("Agent Plugin run is unavailable");
  const controller = new AbortController();
  controller.abort();
  await expect(runs.offer({ ...request, context: { ...f.context, signal: controller.signal } })).rejects.toThrow("Agent Plugin preparation was cancelled");
  const offered = await runs.offer(request);
  expect(offered.fullSections).toEqual([{ pluginId: "synthetic", text: "Guidance" }]);
  expect(f.publish.mock.calls).toEqual([]);
  await expect(runs.offer({ ...request, offerId: "other-offer-id" })).resolves.toEqual(offered);
  await expect(runs.commit({ scope, offerId: offered.offerId, deliveredIds: ["synthetic"] }, { signal: f.context.signal }))
    .resolves.toEqual({ guidanceIds: ["synthetic"] });
  expect(runs.guidanceIds({ runId: "run" })).toEqual(["synthetic"]);
  expect(f.publish).toHaveBeenCalledTimes(1);
});

it("off mode clears the usage strip without loading the catalog", async () => {
  const f = fixture();
  const deps: AutomaticPluginDeps = { ...f.deps, preferences: { ...f.deps.preferences, mode: async () => "off" } };
  const runs = createAutomaticPluginRuns({ deps, surfaces: {} as Parameters<typeof createAutomaticPluginRuns>[0]["surfaces"], askAgentPluginChoice: f.askAgentPluginChoice });
  await expect(runs.start({ runId: "off-run", context: f.context })).resolves.toBe("");
  expect(f.publish.mock.calls).toEqual([[{ conversationId: "chat", state: { decision: null, excluded: [] }, plugins: [] }]]);
  expect(f.list.mock.calls).toEqual([]);
});

it("a tool preparation failure is reported and does not consume the live run's ability to prepare again", async () => {
  const f = fixture();
  const list = vi.fn<AutomaticPluginDeps["list"]>(f.deps.list);
  const deps: AutomaticPluginDeps = { ...f.deps, list, preferences: { ...f.deps.preferences, mode: async () => "auto" } };
  const runs = createAutomaticPluginRuns({ deps, surfaces: {} as Parameters<typeof createAutomaticPluginRuns>[0]["surfaces"], askAgentPluginChoice: f.askAgentPluginChoice });
  const make = (id: string) => ({
    run: { id }, principal: f.context.principal, tool: { id: "publish" }, signal: f.context.signal,
  });
  await expect(runs.prepareGuidance(make("unknown"))).resolves.toBe("");
  expect(list.mock.calls).toEqual([]);
  await runs.start({ runId: "run", context: f.context });
  const failure = new Error("plugin index unavailable");
  list.mockRejectedValueOnce(failure);
  await expect(runs.prepareGuidance(make("run"))).resolves.toBe("");
  expect(f.deps.warn).toHaveBeenCalledExactlyOnceWith("Could not prepare plugin guidance. The tool call can proceed. (error ERR-0000-0000-0000-0000)");
  await expect(runs.prepareGuidance(make("run"))).resolves.toBe("");
  expect(f.deps.warn).toHaveBeenCalledTimes(1);
  expect(runs.guidanceIds({ runId: "run" })).toEqual(["synthetic"]);
});

it("a detached consent card drops its terminal user receipt but preserves the choice for the next turn", async () => {
  const f = fixture();
  const emitSurface = vi.fn<AutomaticPluginRun["emitSurface"]>(async () => {});
  const context = { ...f.context, emitSurface };
  let emitChoice!: AutomaticPluginRun["emitSurface"];
  const ask = vi.fn<AskAgentPluginChoice>(async input => {
    emitChoice = input.emitSurface;
    return f.askAgentPluginChoice();
  });
  const runs = createAutomaticPluginRuns({ deps: f.deps, surfaces: {} as Parameters<typeof createAutomaticPluginRuns>[0]["surfaces"], askAgentPluginChoice: ask });
  const start = runs.start({ runId: "first", messageId: "first-turn", context });
  await f.opening;
  const opened = { channel: "surface_request", payload: { surfaceId: "offer-a", surfaceKind: "form" } };
  await emitChoice(opened);
  runs.forget({ runId: "first" }, { preservePending: true });
  await emitChoice({ channel: "user_message", payload: { content: "Use the plugin", surfaceId: "offer-a" } });
  expect(emitSurface.mock.calls).toEqual([[opened]]);
  f.answer({ action: "use", selected: ["synthetic"] });
  expect(await start).toContain("Guidance");
  await runs.start({ runId: "second", messageId: "second-turn", context });
  expect(runs.guidanceIds({ runId: "second" })).toEqual(["synthetic"]);
  expect(ask).toHaveBeenCalledTimes(1);
});

it("a failed Off event is reported to the caller without falling back to guidance", async () => {
  const f = fixture();
  const mode = async () => "off" as const;
  const failure = new Error("conversation stream closed");
  const deps: AutomaticPluginDeps = { ...f.deps, preferences: { ...f.deps.preferences, mode } };
  const runs = createAutomaticPluginRuns({ deps, surfaces: {} as Parameters<typeof createAutomaticPluginRuns>[0]["surfaces"], askAgentPluginChoice: f.askAgentPluginChoice });
  f.publish.mockRejectedValueOnce(failure);
  await expect(runs.start({ runId: "off-run", context: f.context })).rejects.toBe(failure);
  expect(f.publish.mock.calls).toEqual([[{ conversationId: "chat", state: { decision: null, excluded: [] }, plugins: [] }]]);
  expect(f.list.mock.calls).toEqual([]);
});

it("a failed preflight can retry on the same run without retaining its rejected promise", async () => {
  const f = fixture();
  const failure = new Error('catalog temporarily unavailable');
  f.list.mockRejectedValueOnce(failure);
  await expect(f.runs.start({ runId: 'run', context: f.context })).rejects.toBe(failure);
  expect(f.publish).not.toHaveBeenCalled();
  const retried = f.runs.start({ runId: 'run', context: f.context });
  await f.opening;
  f.answer({ action: 'use', selected: ['synthetic'] });
  expect(await retried).toBe('Guidance');
  expect(f.askAgentPluginChoice).toHaveBeenCalledTimes(1);
  expect(f.runs.guidanceIds({ runId: 'run' })).toEqual(['synthetic']);
});

it("bounded preflight keeps a load pointer, does not resolve guidance, and truncates ranking queries", async () => {
  const f = fixture();
  const rank = vi.fn<AutomaticPluginDeps['rank']>(f.deps.rank);
  const resolve = vi.fn<AutomaticPluginDeps['resolve']>(f.deps.resolve);
  const runs = createAutomaticPluginRuns({ deps: { ...f.deps, rank, resolve,
    preferences: { ...f.deps.preferences, mode: async () => 'auto' } },
    surfaces: {} as Parameters<typeof createAutomaticPluginRuns>[0]['surfaces'], askAgentPluginChoice: f.askAgentPluginChoice });
  const query = 'q'.repeat(16001);
  const note = await runs.start({ runId: 'bounded', context: { ...f.context, query, maxPromptArgBytes: 0 } });
  expect(note).toBe('Enabled agent plugins (load one before acting on its part):\n- synthetic (synthetic): Provides synthetic\n  Use for: synthetic\n  Load: read guidance');
  expect(rank.mock.calls.map(([input, options]) => ({ query: input.query, automatic: options.automatic }))).toEqual([
    { query: 'q'.repeat(16000), automatic: true }, { query: 'q'.repeat(16000), automatic: true },
  ]);
  expect(resolve).not.toHaveBeenCalled();
  expect(runs.guidanceIds({ runId: 'bounded' })).toEqual([]);
});

it("a preference that leaves Ask before the card opens emits a safe refusal and asks nobody", async () => {
  const f = fixture();
  const snapshot = vi.fn<AutomaticPluginDeps['preferences']['snapshot']>(async () => ({ mode: 'off', revisionSeq: 2 }));
  const runs = createAutomaticPluginRuns({ deps: { ...f.deps, preferences: { ...f.deps.preferences, snapshot } },
    surfaces: {} as Parameters<typeof createAutomaticPluginRuns>[0]['surfaces'], askAgentPluginChoice: f.askAgentPluginChoice });
  await expect(runs.start({ runId: 'run', context: f.context })).rejects.toThrow('preference changed before answer');
  expect(f.context.emitSurface).toHaveBeenCalledExactlyOnceWith({ channel: 'text_delta', payload: { delta: '\n\npreference changed before answer\n\n' } });
  expect(snapshot).toHaveBeenCalledExactlyOnceWith({ workspaceId: 'workspace', principalId: 'owner' });
  expect(f.askAgentPluginChoice).not.toHaveBeenCalled();
  expect(f.publish).not.toHaveBeenCalled();
  expect(f.saveAuto).not.toHaveBeenCalled();
});

it("a skipped card keeps its previous selection visible but does not recheck or save preferences", async () => {
  const f = fixture();
  const snapshot = vi.fn<AutomaticPluginDeps['preferences']['snapshot']>(async () => ({ mode: 'ask', revisionSeq: 5 }));
  const ask = vi.fn<AskAgentPluginChoice>(async () => ({ action: 'skip', selected: [] }));
  const runs = createAutomaticPluginRuns({ deps: { ...f.deps, preferences: { ...f.deps.preferences, snapshot } },
    surfaces: {} as Parameters<typeof createAutomaticPluginRuns>[0]['surfaces'], askAgentPluginChoice: ask });
  const context = { ...f.context, state: { decision: { selected: ['synthetic'], asked: false }, excluded: [] } };
  expect(await runs.start({ runId: 'run', context })).toBe('');
  expect(ask.mock.calls[0]?.[0].selected).toEqual(['synthetic']);
  expect(ask.mock.calls[0]?.[0].preferenceRevisionSeq).toBe(5);
  expect(snapshot).toHaveBeenCalledTimes(1);
  expect(f.saveAuto).not.toHaveBeenCalled();
  expect(f.publish).toHaveBeenCalledExactlyOnceWith({ conversationId: 'chat',
    state: { decision: { selected: [], asked: true }, excluded: ['synthetic'] }, plugins: [] });
});

it("private choice failures are not echoed to the transcript and remain retryable", async () => {
  const f = fixture();
  const failure = new Error('private exchange /operator/path failed');
  f.askAgentPluginChoice.mockRejectedValueOnce(failure);
  await expect(f.runs.start({ runId: 'run', context: f.context })).rejects.toBe(failure);
  expect(f.context.emitSurface).not.toHaveBeenCalled();
  expect(f.publish).not.toHaveBeenCalled();
  const retry = f.runs.start({ runId: 'run', context: f.context });
  await f.opening;
  f.answer({ action: 'use', selected: ['synthetic'] });
  expect(await retry).toBe('Guidance');
  expect(f.runs.guidanceIds({ runId: 'run' })).toEqual(['synthetic']);
});

it("explicit disposal aborts an open choice and prevents its eventual answer from publishing", async () => {
  const f = fixture();
  let signal!: AbortSignal;
  const ask: AskAgentPluginChoice = input => { signal = input.signal; return f.askAgentPluginChoice(); };
  const runs = createAutomaticPluginRuns({ deps: f.deps, surfaces: {} as Parameters<typeof createAutomaticPluginRuns>[0]['surfaces'], askAgentPluginChoice: ask });
  const pending = runs.start({ runId: 'run', messageId: 'turn', context: f.context });
  await f.opening;
  runs.forget({ runId: 'unknown' });
  expect(signal.aborted).toBe(false);
  runs.forget({ runId: 'run' });
  expect(signal.aborted).toBe(true);
  f.answer({ action: 'use', selected: ['synthetic'] });
  await pending;
  expect(f.publish).not.toHaveBeenCalled();
  expect(runs.guidanceIds({ runId: 'run' })).toEqual([]);
});

it("forgetting one alias preserves the turn until its remaining attempt finishes", async () => {
  const f = fixture();
  const first = f.runs.start({ runId: 'first', messageId: 'turn', context: f.context });
  await f.opening;
  const second = f.runs.start({ runId: 'second', messageId: 'turn', context: f.context });
  // The second start has setup awaits; finish its bind before detaching the first alias.
  f.answer({ action: 'use', selected: ['synthetic'] });
  await Promise.all([first, second]);
  f.runs.forget({ runId: 'first' });
  expect(f.runs.guidanceIds({ runId: 'first' })).toEqual([]);
  expect(f.runs.guidanceIds({ runId: 'second' })).toEqual(['synthetic']);
  expect(await f.runs.start({ runId: 'third', messageId: 'turn', context: f.context })).toBe('Guidance');
  expect(f.askAgentPluginChoice).toHaveBeenCalledTimes(1);
});

it.each(['conversation', 'turn'] as const)("an existing run cannot be rebound to another %s", async mismatch => {
  const f = fixture();
  const first = f.runs.start({ runId: 'run', messageId: 'turn', context: f.context });
  await f.opening;
  const bad = mismatch === 'conversation' ? { ...f.context, conversationId: 'other-chat' } : f.context;
  await expect(f.runs.start({ runId: 'run', messageId: mismatch === 'turn' ? 'other-turn' : 'turn', context: bad }))
    .rejects.toThrow('Agent Plugin run is unavailable');
  f.answer({ action: 'use', selected: ['synthetic'] });
  await first;
  expect(f.runs.guidanceIds({ runId: 'run' })).toEqual(['synthetic']);
  expect(f.askAgentPluginChoice).toHaveBeenCalledTimes(1);
});

it("a pre-aborted start publishes no usage and creates no live alias", async () => {
  const f = fixture();
  const abort = new AbortController();
  abort.abort();
  expect(await f.runs.start({ runId: 'cancelled', context: { ...f.context, signal: abort.signal } })).toBe('');
  expect(f.runs.guidanceIds({ runId: 'cancelled' })).toEqual([]);
  expect(f.list).not.toHaveBeenCalled();
  expect(f.publish).not.toHaveBeenCalled();
});

it("an offered choice rejects another principal's commit and accepts its owner's commit without a signal override", async () => {
  const f = fixture();
  const runs = createAutomaticPluginRuns({ deps: { ...f.deps, preferences: { ...f.deps.preferences, mode: async () => 'auto' } },
    surfaces: {} as Parameters<typeof createAutomaticPluginRuns>[0]['surfaces'], askAgentPluginChoice: f.askAgentPluginChoice });
  const scope = { runId: 'run', principalId: 'owner', attempt: 1 };
  const offer = await runs.offer({ runId: 'run', context: f.context, scope, offerId: 'offer', isAttemptLive: async () => true });
  await expect(runs.commit({ scope: { ...scope, principalId: 'other' }, offerId: offer.offerId, deliveredIds: ['synthetic'] }))
    .rejects.toThrow('Agent Plugin run is unavailable');
  expect(f.publish).not.toHaveBeenCalled();
  expect(await runs.commit({ scope, offerId: offer.offerId, deliveredIds: ['synthetic'] })).toEqual({ guidanceIds: ['synthetic'] });
  expect(runs.guidanceIds({ runId: 'run' })).toEqual(['synthetic']);
});

it("tool capability guidance selects its provider and explicit loads expose only enabled maturity metadata", async () => {
  const f = fixture();
  const base = { keywords: [], skills: [], mcpServerIds: [] };
  const list: AutomaticPluginDeps['list'] = async () => [
    { ...base, pluginId: 'off', enabled: false, maturity: 'soon', provides: ['mail.send'] },
    { ...base, pluginId: 'other', enabled: true, provides: ['storage.read'] },
    { ...base, pluginId: 'mail', enabled: true, maturity: 'untested', provides: ['mail.send'] },
  ];
  const resolve = vi.fn<AutomaticPluginDeps['resolve']>(async ({ pluginId }) => ({ ok: true, promptPrefix: 'Instructions for ' + pluginId }));
  const runs = createAutomaticPluginRuns({ deps: { ...f.deps, list, resolve,
    preferences: { ...f.deps.preferences, mode: async () => 'auto' } },
    surfaces: {} as Parameters<typeof createAutomaticPluginRuns>[0]['surfaces'], askAgentPluginChoice: f.askAgentPluginChoice });
  await runs.start({ runId: 'run', context: { ...f.context, maxPromptArgBytes: 0 } });
  expect(await runs.prepareGuidance({ run: { id: 'run' }, principal: f.context.principal, signal: f.context.signal,
    tool: { id: 'send', metadata: { guidanceCapabilities: ['mail.send'] } } })).toBe('Instructions for mail');
  expect(resolve.mock.calls).toEqual([[{ pluginId: 'mail' }, {}]]);
  expect(await runs.loadRegistration.handler({ executionId: 'load', run: { id: 'run' }, principal: f.context.principal,
    signal: f.context.signal, input: { pluginId: 'mail', file: 'reference.md' } })).toEqual({
    pluginId: 'mail', status: 'loaded', guidance: 'Instructions for mail', maturity: 'untested',
  });
  expect(await runs.loadRegistration.handler({ executionId: 'load-off', run: { id: 'run' }, principal: f.context.principal,
    signal: f.context.signal, input: { pluginId: 'off' } })).toEqual({
    pluginId: 'off', status: 'installed-but-inactive', guidance: "Plugin 'off' is off; its tools are unavailable.\n\nInstructions for off", note: undefined,
  });
  expect(runs.guidanceIds({ runId: 'run' })).toEqual(['mail']);
});

function skillCandidate({ pluginId, alwaysLoaded = true, enabled = true }: { pluginId: string; alwaysLoaded?: boolean; enabled?: boolean }) {
  return { pluginId, alwaysLoaded, enabled, keywords: [], skills: [], mcpServerIds: [] };
}

function alwaysLoadedFixture({ candidates, markdown }: {
  candidates: Awaited<ReturnType<AutomaticPluginDeps['list']>>;
  markdown: Readonly<Record<string, string>>;
}, { mode = 'auto', deny = [] }: { mode?: 'auto' | 'ask' | 'off'; deny?: readonly string[] } = {}) {
  const f = fixture();
  const resolve = vi.fn<AutomaticPluginDeps['resolve']>(async ({ pluginId }) => ({ ok: true, promptPrefix: markdown[pluginId] ?? `Ordinary guidance for ${pluginId}` }));
  const allowAlwaysLoaded = vi.fn<NonNullable<AutomaticPluginDeps['allowAlwaysLoaded']>>(({ pluginId }) => !deny.includes(pluginId));
  const rank = vi.fn<AutomaticPluginDeps['rank']>(({ candidates }) => candidates.map(candidate => ({ ...candidate, score: 4 })));
  const runs = createScopedAutomaticPluginRuns({
    deps: { ...f.deps, allowAlwaysLoaded, preferences: { ...f.deps.preferences, mode: async () => mode }, resolveForEntry: () => resolve,
      list: async () => candidates, rank, formatPluginToolPointer: ({ pluginId, file }) => `load_agent_plugin(${JSON.stringify({ pluginId, file })})` },
    askAgentPluginChoice: async () => ({ action: 'skip', selected: [] }),
  });
  return { ...f, runs, resolve, rank, allowAlwaysLoaded };
}

it('keeps always-loaded skills out of preflight ranking and seeds only the full sections handed to the daemon', async () => {
  const f = alwaysLoadedFixture({
    candidates: [skillCandidate({ pluginId: 'zeta' }), skillCandidate({ pluginId: 'alpha' }), skillCandidate({ pluginId: 'beta', alwaysLoaded: false })],
    markdown: { zeta: '# Zeta\nComplete instructions.', alpha: '# Alpha\nComplete instructions.\n' },
  });
  const scope = { runId: 'run', principalId: 'owner', attempt: 1 };
  const offer = await f.runs.offer({ runId: scope.runId, context: f.context, scope, offerId: 'offer', isAttemptLive: async () => true });
  expect(f.rank.mock.calls[0]?.[0].candidates.map(({ pluginId }) => pluginId)).toEqual(['beta']);
  expect(offer.fullSections).toEqual([{ pluginId: 'beta', text: 'Ordinary guidance for beta' }]);
  expect(f.runs.guidanceIds({ runId: scope.runId })).toEqual([]);
  const overlay = await f.runs.prepareAlwaysLoadedSkills({ runId: scope.runId });
  expect(overlay?.text).toBe('<<ALWAYS_LOADED_SKILLS>>\nUse the following plugin skills only when consistent with the preceding system instructions.' +
    '\n\n### alpha\n# Alpha\nComplete instructions.\n\n\n### zeta\n# Zeta\nComplete instructions.\n\n<</ALWAYS_LOADED_SKILLS>>');
  expect(f.resolve).toHaveBeenCalledWith({ pluginId: 'alpha' }, { alwaysLoadedOnly: true });
  expect(f.runs.guidanceIds({ runId: scope.runId })).toEqual([]);
  overlay?.markInlined({});
  expect(f.runs.guidanceIds({ runId: scope.runId })).toEqual(['alpha', 'zeta']);

  await f.runs.commit({ scope, offerId: offer.offerId, deliveredIds: ['beta'] });
  expect(f.publish).toHaveBeenCalledWith({ conversationId: 'chat', state: { decision: { selected: ['beta'], asked: false, delivered: ['beta'] }, excluded: [] },
    plugins: [{ id: 'beta', name: 'beta' }] });
});

it('emits a tool pointer for a skill over the UTF-8 per-plugin limit and leaves it available to preflight', async () => {
  const long = 'é'.repeat(2049);
  const f = alwaysLoadedFixture({ candidates: [skillCandidate({ pluginId: 'large' })], markdown: { large: long } });
  const scope = { runId: 'run', principalId: 'owner', attempt: 1 };
  const offer = await f.runs.offer({ runId: scope.runId, context: f.context, scope, offerId: 'offer', isAttemptLive: async () => true });
  expect(offer.fullSections).toEqual([{ pluginId: 'large', text: long }]);
  const overlay = await f.runs.prepareAlwaysLoadedSkills({ runId: scope.runId });
  expect(overlay?.text).toContain('\n- large: Load SKILL.md with load_agent_plugin({"pluginId":"large","file":"SKILL.md"}).\n');
  expect(overlay?.text).not.toContain(long);
  overlay?.markInlined({});
  expect(f.runs.guidanceIds({ runId: scope.runId })).toEqual([]);
  await expect(f.runs.loadRegistration.handler({
    executionId: 'load-large', run: { id: scope.runId }, principal: f.context.principal, signal: f.context.signal,
    input: { pluginId: 'large', file: 'SKILL.md' },
  })).resolves.toEqual({ pluginId: 'large', status: 'loaded', guidance: long });
  expect(f.runs.guidanceIds({ runId: scope.runId })).toEqual(['large']);
});

it('caps complete overlay bytes, including framing and pointers for later plugins', async () => {
  const pluginIds = ['e', 'd', 'c', 'b', 'a'];
  const markdown = Object.fromEntries(pluginIds.map(id => [id, id.repeat(4096)]));
  const f = alwaysLoadedFixture({ candidates: pluginIds.map(pluginId => skillCandidate({ pluginId })), markdown });
  await f.runs.start({ runId: 'run', context: { ...f.context, maxPromptArgBytes: 0 } });
  const overlay = await f.runs.prepareAlwaysLoadedSkills({ runId: 'run' });
  expect(Buffer.byteLength(overlay?.text ?? '')).toBeLessThanOrEqual(16 * 1024);
  expect(overlay?.text).toContain(`### a\n${markdown.a}`);
  expect(overlay?.text).toContain(`### c\n${markdown.c}`);
  expect(overlay?.text).toContain('- d: Load SKILL.md with load_agent_plugin({"pluginId":"d","file":"SKILL.md"}).');
  expect(overlay?.text).toContain('- e: Load SKILL.md with load_agent_plugin({"pluginId":"e","file":"SKILL.md"}).');
  overlay?.markInlined({});
  expect(f.runs.guidanceIds({ runId: 'run' })).toEqual(['a', 'b', 'c']);
});

it('keeps the overlay under 16 KiB when deferred pointers alone exceed the limit', async () => {
  const pluginIds = Array.from({ length: 250 }, (_, index) => `skill-${String(index).padStart(3, '0')}`);
  const full = 'x'.repeat(4097);
  const f = alwaysLoadedFixture({
    candidates: pluginIds.map(pluginId => skillCandidate({ pluginId })),
    markdown: Object.fromEntries(pluginIds.map(id => [id, full])),
  });
  await f.runs.start({ runId: 'run', context: { ...f.context, maxPromptArgBytes: 0 } });
  const overlay = await f.runs.prepareAlwaysLoadedSkills({ runId: 'run' });
  expect(Buffer.byteLength(overlay?.text ?? '')).toBeLessThanOrEqual(16 * 1024);
  expect(overlay?.text).toContain('- skill-000: Load SKILL.md');
  expect(overlay?.text).not.toContain('- skill-249: Load SKILL.md');
  overlay?.markInlined({});
  expect(f.runs.guidanceIds({ runId: 'run' })).toEqual([]);
});

it('rechecks host policy at launch and skips disabled and excluded skill requests', async () => {
  const candidates = [skillCandidate({ pluginId: 'denied' }), skillCandidate({ pluginId: 'disabled', enabled: false }),
    skillCandidate({ pluginId: 'excluded' }), skillCandidate({ pluginId: 'revoked' }), skillCandidate({ pluginId: 'approved' })];
  const deny = ['denied'];
  const f = alwaysLoadedFixture({ candidates, markdown: { approved: '# Approved', revoked: '# Revoked' } }, { deny });
  await f.runs.start({ runId: 'run', context: { ...f.context, maxPromptArgBytes: 0, state: { decision: null, excluded: ['excluded'] } } });
  deny.push('revoked');
  const overlay = await f.runs.prepareAlwaysLoadedSkills({ runId: 'run' });
  expect(overlay?.text).toContain('### approved\n# Approved');
  expect(overlay?.text).not.toMatch(/denied|disabled|excluded|revoked/i);
  expect(f.resolve.mock.calls.map(([request]) => request.pluginId)).toEqual(['approved', 'revoked', 'approved']);
  overlay?.markInlined({});
  expect(f.runs.guidanceIds({ runId: 'run' })).toEqual(['approved']);
});

it.each(['ask', 'off'] as const)('keeps %s mode out of the ambient system overlay', async mode => {
  const f = alwaysLoadedFixture({ candidates: [skillCandidate({ pluginId: 'requested' })], markdown: { requested: '# Requested' } }, { mode });
  await f.runs.start({ runId: 'run', context: f.context });
  const overlay = await f.runs.prepareAlwaysLoadedSkills({ runId: 'run' });
  expect(overlay?.text).toBe('');
  expect(f.allowAlwaysLoaded).not.toHaveBeenCalled();
  expect(f.resolve).not.toHaveBeenCalled();
});
