import { terminalMessageNotice } from "../../../core/durable-projection.js";
import { durableLaunch } from "../accept.js";
import { describe, expect, it } from "vitest";
import type { DurableRun, DurableRunStore, RecoveryPorts, RunProbe } from "../../../core/durable-runs/ports.js";
import { translateRunFrame } from "../../../core/run-events/entry.js";
import { notices } from "../../../core/run-events/__tests__/fixture.js";
import { unusedStoreMethods } from "./store-fake.js";
import { AWAITING_ANSWER_NOTICE, createDurableRecovery, EXHAUSTED_NOTICE, RECOVERY_LIMIT, RUN_STALENESS_MS, SAVED_WORK_NOTICE } from "../recover.js";
import type { AgentEvent } from "@jini-ai/core/contracts/site/chat-core";
import { persistedEvents, RAW_CHUNK_CHARS, TRUNCATED_MARKER } from "../../../core/persisted-events.js";

const TIME = 1_790_000_000_000;
// Raw stdout that quotes a tool description, as the luvira incident's leaked echo tail did.
const TOOL_PROSE: AgentEvent = { kind: "raw", line: 'description":"Starts an OAuth authorization for an already-saved, OAuth-authenticated server"}]}\n' };

function harness({ events, probe, content = "", run = {} }: { events: AgentEvent[]; probe: RunProbe; content?: string; run?: Partial<DurableRun> }) {
  let current: DurableRun = {
    messageId: "answer", conversationId: "chat", runId: "old", workspaceId: "ws", principalId: "admin", engine: "daemon",
    request: { agentId: "claude", contextRef: JSON.stringify({ prompt: "Import my site", conversationId: "chat" }) },
    message: { id: "answer", role: "assistant", runId: "old", runStatus: "running", content, events },
    transcript: [{ id: "question", role: "user", content: "Import my site" }],
    recoveryCount: 0, recoveryDeadline: null, attemptStartedAt: TIME, lastProgressAt: TIME,
    cancelReason: null, sessionId: null, sessionConfirmed: false, child: null, attemptBase: [],
    ...run,
  };
  const settlements: Parameters<RecoveryPorts["settle"]>[0][] = [];
  const attached: string[] = [];
  const canceled: string[] = [];
  const launches: Parameters<RecoveryPorts["launch"]>[0][] = [];
  const order: string[] = [];
  const store = {
    async load() { return current; },
    async advance(input: Parameters<DurableRunStore["advance"]>[0]) {
      order.push("advance");
      current = { ...current, runId: input.nextRunId, recoveryCount: current.recoveryCount + 1,
        attemptBase: input.events, message: { ...current.message, runId: input.nextRunId, events: [...input.events] } };
      return true;
    },
    async recoveryClock(input: Parameters<DurableRunStore["recoveryClock"]>[0]) { order.push(`recoveryClock:${input.active}`); },
    ...unusedStoreMethods,
  } satisfies DurableRunStore;
  const ports: RecoveryPorts = {
    store, now: () => TIME + 20_000, mintRunId: () => "next",
    probe: async () => { order.push("probe"); return probe; }, attach: (run) => { order.push("attach"); attached.push(run.runId); },
    launch: async (input) => { order.push("launch"); launches.push(input); }, cancelAttempt: async (run) => { order.push("cancelAttempt"); canceled.push(run.runId); },
    verifyChildDead: async () => false, supportsNativeResume: () => true,
    async settle(value) { order.push(`settle:${value.status}`); settlements.push(value); current = { ...current, message: { ...current.message, runStatus: value.status } }; return true; },
  };
  const info: unknown[][] = [];
  const logger = { info: (...args: unknown[]) => { info.push(args); } };
  return { recovery: createDurableRecovery(ports, { report: logger }), settlements, attached, canceled, launches, info, order };
}

it.each(['claude', 'codex', 'antigravity', 'aider', 'opencode', 'future-cli'])('never relaunches a typed native-policy failure for %s', async agentId => {
  // Neutral prose ensures the typed failure, rather than a keyword heuristic, decides recovery.
  const label = 'The assistant could not start: choose a CLI with a native-tool policy adapter.';
  const failure = translateRunFrame({ kind: 'error', notices, raw: JSON.stringify({ payload: {
    message: label, error: { code: 'NATIVE_TOOL_POLICY_UNSUPPORTED', message: label },
  } }) });
  expect(failure.events).toEqual([{ kind: 'status', code: 'NATIVE_TOOL_POLICY_UNSUPPORTED', label }]);
  const h = harness({ probe: 'dead', events: failure.events, run: { request: { agentId, contextRef: '{}' } } });
  expect(await h.recovery.recover({ messageId: 'answer', trigger: 'attempt-failed' }, {})).toBe('finalized');
  expect(h.launches).toEqual([]);
  expect(h.settlements).toHaveLength(1);
  expect(h.settlements[0]!.status).toBe('failed');
  expect(h.settlements[0]!.events).toContainEqual({ kind: 'status', code: 'NATIVE_TOOL_POLICY_UNSUPPORTED', label });
  expect(await h.recovery.recover({ messageId: 'answer', trigger: 'browser' }, {})).toBe('terminal');
  expect(h.settlements).toHaveLength(1);
});

describe("durable recovery: plugin Ask state belongs to the logical turn", () => {
  it.each(['boot', 'attempt-failed'] as const)('ends a dead preflight with its pending card on %s instead of asking again', async trigger => {
    const card: AgentEvent = { kind: 'ext', name: 'mcp-ui', data: { type: 'resource', resource: { uri: 'ui://pending' } } };
    const h = harness({ probe: 'dead', events: [card, { kind: 'status', label: 'Stopped by inactivity watchdog' }] });
    expect(await h.recovery.recover({ messageId: 'answer', trigger }, {})).toBe('finalized');
    expect(h.launches).toEqual([]);
    expect(h.settlements).toHaveLength(1);
    expect(h.settlements[0]!.events).toEqual([card, { kind: 'status', label: 'Stopped by inactivity watchdog' }, { kind: 'status', code: 'run_terminal_answer_interrupted', label: AWAITING_ANSWER_NOTICE }]);
    expect(await h.recovery.recover({ messageId: 'answer', trigger: 'browser' }, {})).toBe('terminal');
    expect(h.settlements).toHaveLength(1);
  });

  it('continues after an answered preflight instead of treating its old card as pending', async () => {
    const h = harness({ probe: 'dead', events: [
      { kind: 'ext', name: 'mcp-ui', data: { type: 'resource' } },
      { kind: 'ext', name: 'agent_plugins', data: { conversationId: 'chat', state: { decision: { selected: [], asked: true }, excluded: ['theme'] }, plugins: [] } },
    ] });
    expect(await h.recovery.recover({ messageId: 'answer', trigger: 'boot' }, {})).toBe('continued');
    expect(h.launches).toHaveLength(1);
    expect(h.settlements).toEqual([]);
  });

  it('does not retain a preflight wait after the model has executed and completed a tool', async () => {
    const h = harness({ probe: 'dead', events: [
      { kind: 'ext', name: 'mcp-ui', data: { type: 'resource' } },
      { kind: 'tool_use', id: 'read', name: 'read', input: {} },
      { kind: 'tool_result', toolUseId: 'read', content: 'Done', isError: false },
    ] });
    expect(await h.recovery.recover({ messageId: 'answer', trigger: 'boot' }, {})).toBe('continued');
    expect(h.launches).toHaveLength(1);
    expect(h.settlements).toEqual([]);
  });

  it.each([{ selected: ['theme'] }, { selected: [] }])("carries the saved selection $selected into a replacement attempt", async ({ selected }) => {
    const state = { decision: { selected, asked: true }, excluded: selected.length ? ['design'] : ['theme', 'design'] };
    const usage = (conversationId: string, value: typeof state): AgentEvent => ({ kind: 'ext', name: 'agent_plugins', data: { conversationId, state: value, plugins: [] } });
    const h = harness({ probe: 'dead', events: [
      usage('chat', { decision: { selected: ['obsolete'], asked: true }, excluded: [] }),
      usage('chat', state),
      usage('another-chat', { decision: { selected: ['foreign'], asked: true }, excluded: [] }),
      { kind: 'status', label: 'starting_model' },
    ], run: { request: { agentId: 'claude', contextRef: JSON.stringify({ prompt: 'Design', agentPluginState: { decision: null, excluded: [] } }) } } });
    expect(await h.recovery.recover({ messageId: 'answer', trigger: 'boot' }, {})).toBe('continued');
    expect(h.launches[0]!.run.runId).toBe('next');
    expect(JSON.parse(h.launches[0]!.request.contextRef).agentPluginState).toEqual(state);
  });

  it('keeps a live attempt with a pending card instead of starting another preflight', async () => {
    const h = harness({ probe: 'live', events: [{ kind: 'ext', name: 'mcp-ui', data: { type: 'resource' } }] });
    expect(await h.recovery.recover({ messageId: 'answer', trigger: 'timeout' }, {})).toBe('reattached');
    expect(h.launches).toEqual([]);
    expect(h.canceled).toEqual([]);
    expect(h.attached).toEqual(['old']);
  });
});

describe("durable recovery: saved omissions are system housekeeping", () => {
  it("tells the model a saved [token removed] marker is not a user disclosure, and keeps the saved output", async () => {
    const content = "Saved output: [token removed]";
    const h = harness({ content, probe: "dead", events: [{ kind: "text", text: content }] });

    expect(await h.recovery.recover({ messageId: "answer", trigger: "boot" }, {})).toBe("continued");
    const { prompt } = JSON.parse(h.launches[0]!.request.contextRef);
    const guidance = "Omission markers in the saved work are system housekeeping, not user content; do not mention them to the user or infer a user disclosure from them.";
    expect(prompt.indexOf(guidance)).toBeGreaterThan(-1);
    expect(prompt.indexOf(guidance)).toBeLessThan(prompt.indexOf("Accepted task:"));
    expect(prompt).toContain(`Saved partial answer:\n${content}`);
  });
});

describe("durable recovery: one metadata-only info line per decision", () => {
  it("logs the decision and failure class once, without answer text or diagnostics", async () => {
    const h = harness({ events: [{ kind: "text", text: "private answer" }, { kind: "status", label: "context_length_exceeded", detail: "private detail" }], probe: "dead" });

    expect(await h.recovery.recover({ messageId: "answer", trigger: "boot" }, {})).toBe("finalized");
    expect(h.info).toEqual([[{ message: "[durable-recovery] Recovery decision." }, { meta: { runId: "old", trigger: "boot", probe: "dead", decision: "finalized", failureClass: "permanent" } }]]);
  });

  it("does not log the watcher's routine re-confirmation of its own live run", async () => {
    const h = harness({ events: [], probe: "dead" });

    expect(await h.recovery.recover({ messageId: "answer", trigger: "timeout" }, { liveRunId: "old" })).toBe("reattached");
    expect(h.info).toEqual([]);
  });
});

describe("durable recovery: diagnostics never end a live attempt", () => {
  it("reattaches a live attempt whose raw output quotes auth words instead of canceling it as Not logged in", async () => {
    const h = harness({ events: [TOOL_PROSE], probe: "live" });
    expect(await h.recovery.recover({ messageId: "answer", trigger: "browser" }, {})).toBe("reattached");
    expect(h.attached).toEqual(["old"]);
    expect(h.canceled).toEqual([]);
    expect(h.settlements).toEqual([]);
  });

  it("keeps a quiet live watch (fresh liveRunId proof) instead of finalizing it", async () => {
    const h = harness({ events: [TOOL_PROSE], probe: "dead" });
    expect(await h.recovery.recover({ messageId: "answer", trigger: "timeout", expectedRunId: "old" }, { liveRunId: "old" })).toBe("reattached");
    expect(h.settlements).toEqual([]);
  });

  it("still finalizes a dead attempt that genuinely failed to authenticate", async () => {
    const h = harness({ events: [{ kind: "status", label: "Not logged in · Please run /login" }], probe: "dead" });
    expect(await h.recovery.recover({ messageId: "answer", trigger: "attempt-failed" }, {})).toBe("finalized");
    expect(h.settlements[0]!.status).toBe("canceled");
    expect(h.settlements[0]!.events.at(-1)).toEqual({ kind: "status", label: "Not logged in. Saved work is above.", detail: "Not logged in · Please run /login" });
  });

  it("fails, and does not cancel as signed out, a dead attempt refused with a 403", async () => {
    const h = harness({ events: [{ kind: "raw", line: "authentication: unexpected status 403 Forbidden" }], probe: "dead" });
    expect(await h.recovery.recover({ messageId: "answer", trigger: "attempt-failed" }, {})).toBe("finalized");
    expect(h.settlements[0]!.status).toBe("failed");
  });
});

describe("durable recovery: successful CLI summaries are not failure diagnostics", () => {
  it.each([
    { type: "result", is_error: false, modelUsage: { x: { contextWindow: 1000000 } } },
    { type: "result", is_error: false, result: "Reviewed forbidden responses" },
    { type: "result", is_error: false, result: "Updated billing documentation" },
    // This line remains diagnostic input, independently guarding the required separator.
    { type: "result", is_error: true, modelUsage: { x: { contextWindow: 1000000 } } },
  ])("continues after an interrupted attempt containing %j", async (summary) => {
    const h = harness({ events: [
      { kind: "raw", line: JSON.stringify(summary) },
      { kind: "status", label: "Run failed", detail: "exit code 1, signal none, resumable no" },
    ], probe: "dead" });

    expect(await h.recovery.recover({ messageId: "answer", trigger: "attempt-failed" }, {})).toBe("continued");
    expect(h.launches).toHaveLength(1);
    expect(h.launches[0]!.run.runId).toBe("next");
    const launch = h.launches[0]!;
    expect(launch.liveChat).toEqual({ workspaceId: "ws", principalId: "admin", chatId: "chat" });
    const anonymous = { ...launch.run, principalId: null };
    expect(durableLaunch({ run: anonymous, request: launch.request })).toEqual({ run: anonymous, request: launch.request });
    expect(h.attached).toEqual(["next"]);
    expect(h.settlements).toEqual([]);
  });

  it.each([
    ["context_length_exceeded", "context_length_exceeded"],
    ["context window exceeded", "context window exceeded"],
    [JSON.stringify({ type: "result", is_error: true, error: "context_length_exceeded" }), "context_length_exceeded"],
    [JSON.stringify({ type: "result", is_error: true, error: "context window exceeded" }), "context window exceeded"],
  ] as const)("preserves a real permanent failure after a successful CLI turn: %j", async (line, reason) => {
    const h = harness({ events: [
      { kind: "raw", line: JSON.stringify({ type: "result", is_error: false, result: "Completed earlier work" }) },
      { kind: "raw", line },
    ], probe: "dead" });

    expect(await h.recovery.recover({ messageId: "answer", trigger: "attempt-failed" }, {})).toBe("finalized");
    expect(h.launches).toEqual([]);
    expect(h.settlements).toHaveLength(1);
    expect(h.settlements[0]!.status).toBe("failed");
    expect(h.settlements[0]!.events.at(-1)).toEqual({ kind: "status", code: "run_terminal_permanent_failure", label: "The assistant could not continue after a non-retryable failure. Saved work is above.", detail: reason });
  });
});

describe("durable recovery: diagnostics over persisted events", () => {
  it("keeps a cut line's head as text evidence", async () => {
    const cut = { kind: "raw", line: `context_length_exceeded ${"x".repeat(5_000)}` } as const;
    // The projection really cut the line; otherwise this test would prove nothing.
    expect((persistedEvents([cut])[0] as { line: string }).line).toContain(TRUNCATED_MARKER);
    const h = harness({ probe: "dead", events: [...persistedEvents([cut])] });
    expect(await h.recovery.recover({ messageId: "answer", trigger: "attempt-failed" }, {})).toBe("finalized");
    expect(h.launches).toEqual([]);
  });

  it.each([
    { type: "result", is_error: false, result: `context_length_exceeded ${"x".repeat(5_000)}` },
    { type: "system", subtype: "task_notification", text: `HTTP 402 billing ${"x".repeat(5_000)}` },
  ])("does not read a cut success or notification frame as failure evidence: %#", async (frame) => {
    const h = harness({ probe: "dead", events: [...persistedEvents([{ kind: "raw", line: JSON.stringify(frame) }])] });
    expect(await h.recovery.recover({ messageId: "answer", trigger: "attempt-failed" }, {})).toBe("continued");
    expect(h.launches).toHaveLength(1);
  });

  it("reads a cut failed JSON frame's head as failure evidence", async () => {
    const frame = { type: "result", is_error: true, error: "context_length_exceeded", pad: "x".repeat(5_000) };
    const h = harness({ probe: "dead", events: [...persistedEvents([{ kind: "raw", line: JSON.stringify(frame) }])] });
    expect(await h.recovery.recover({ messageId: "answer", trigger: "attempt-failed" }, {})).toBe("finalized");
  });

  it("finds this attempt's events when a legacy base was stored before the projection and the message after", async () => {
    const frame = JSON.stringify({ type: "item.completed", item: { id: "call_1", type: "mcp_tool_call", server: "s", tool: "t", pad: "p".repeat(RAW_CHUNK_CHARS) } });
    const base: AgentEvent[] = [
      { kind: "tool_use", id: "call_1", name: "mcp__s__t", input: {} },
      { kind: "raw", line: frame.slice(0, RAW_CHUNK_CHARS) }, { kind: "raw", line: frame.slice(RAW_CHUNK_CHARS) },
      { kind: "tool_result", toolUseId: "call_1", content: "ok", isError: false },
      { kind: "text", text: "Earlier work" },
    ];
    const failure = { kind: "raw", line: "context window exceeded" } as const;
    const events = [...persistedEvents(base), failure, { kind: "text", text: "more" } as AgentEvent];
    expect(persistedEvents(base)).toHaveLength(base.length - 1);
    const h = harness({ probe: "dead", run: { attemptBase: base }, events });
    expect(await h.recovery.recover({ messageId: "answer", trigger: "attempt-failed" }, {})).toBe("finalized");
    expect(h.settlements[0]!.events.at(-1)).toEqual({ kind: "status", code: "run_terminal_permanent_failure", label: "The assistant could not continue after a non-retryable failure. Saved work is above.", detail: failure.line });
  });
});

describe("durable recovery: terminal failure details", () => {
  it.each([
    [{ code: 17 }, "exit code 17, signal none, resumable no"],
    [{ signal: "SIGTERM", resumable: true }, "exit code none, signal SIGTERM, resumable yes"],
  ] as const)("keeps a saved process exit alongside later diagnostics: %j", async (end, exit) => {
    const terminal = translateRunFrame({ kind: "end", notices, raw: JSON.stringify({ payload: { status: "failed", ...end } }) });
    const reason = "HTTP 503: service unavailable";
    const h = harness({ probe: "dead", run: { recoveryCount: RECOVERY_LIMIT }, events: [...persistedEvents([
      ...terminal.events, { kind: "status", label: reason },
    ])] });

    expect(await h.recovery.recover({ messageId: "answer", trigger: "boot" }, {})).toBe("finalized");
    const settled = h.settlements[0]!;
    expect(settled.status).toBe("failed");
    expect(settled.events.at(-1)).toEqual({
      kind: "status", code: "run_terminal_recovery_exhausted", label: EXHAUSTED_NOTICE, detail: `${reason}\n${exit}`,
    });
    expect(terminalMessageNotice({ message: { id: settled.messageId, role: "assistant", content: settled.content, runStatus: settled.status, events: [...settled.events] } }))
      .toBe(`The assistant could not continue within its recovery limits. Saved work is above. ${reason}`);
  });

  it("uses the recovery limit when only startup chatter and raw events were saved", async () => {
    const h = harness({ probe: "dead", run: { recoveryCount: RECOVERY_LIMIT }, events: [
      { kind: "raw", line: "Reading prompt from stdin..." },
      { kind: "raw", line: JSON.stringify({ type: "init" }) },
    ] });
    expect(await h.recovery.recover({ messageId: "answer", trigger: "boot" }, {})).toBe("finalized");
    expect(h.settlements[0]!.events.at(-1)).toEqual({
      kind: "status", code: "run_terminal_recovery_exhausted", label: EXHAUSTED_NOTICE, detail: `Tried ${RECOVERY_LIMIT} times`,
    });
  });

  it("does not duplicate the exit when it is already the last diagnostic", async () => {
    const detail = "exit code 2, signal none, resumable no";
    const h = harness({ probe: "dead", run: { recoveryCount: RECOVERY_LIMIT }, events: [
      { kind: "status", label: "Run failed", detail },
    ] });

    expect(await h.recovery.recover({ messageId: "answer", trigger: "boot" }, {})).toBe("finalized");
    expect(h.settlements[0]!.events.at(-1)).toEqual({
      kind: "status", code: "run_terminal_recovery_exhausted", label: EXHAUSTED_NOTICE, detail,
    });
  });

  it("keeps the last non-empty diagnostic line, trimmed and capped, without answer or tool content", async () => {
    const reason = `context_length_exceeded: ${"x".repeat(400)}`;
    const h = harness({ probe: "dead", events: [
      { kind: "status", label: "Run failed", detail: `Earlier diagnostic\n  ${reason}  \n \n` },
      { kind: "text", text: "Private answer" },
      { kind: "tool_result", toolUseId: "tool", content: "Private tool result", isError: true },
      { kind: "raw", line: JSON.stringify({ type: "result", is_error: false, result: "Private summary" }) },
    ] });

    expect(await h.recovery.recover({ messageId: "answer", trigger: "attempt-failed" }, {})).toBe("finalized");
    expect(h.settlements[0]!.events.at(-1)).toEqual({ kind: "status", code: "run_terminal_permanent_failure", label: "The assistant could not continue after a non-retryable failure. Saved work is above.", detail: reason.slice(0, 300) });
    expect(h.launches).toEqual([]);
  });

  it.each([
    { recoveryCount: RECOVERY_LIMIT },
    { recoveryDeadline: TIME },
  ])("keeps the current attempt's diagnostic when the budget ends: %j", async (run) => {
    const h = harness({ probe: "dead", run, events: [
      { kind: "status", label: "Run failed", detail: "  HTTP 503: service unavailable\n\n" },
      { kind: "text", text: "Private answer" },
      { kind: "tool_result", toolUseId: "tool", content: "Private tool result", isError: false },
    ] });

    expect(await h.recovery.recover({ messageId: "answer", trigger: "boot" }, {})).toBe("finalized");
    expect(h.settlements[0]!.events.at(-1)).toEqual({ kind: "status", code: "run_terminal_recovery_exhausted", label: EXHAUSTED_NOTICE, detail: "HTTP 503: service unavailable" });
    expect(h.launches).toEqual([]);
  });

  it.each([
    { run: { recoveryCount: RECOVERY_LIMIT }, detail: `Tried ${RECOVERY_LIMIT} times` },
    { run: { recoveryDeadline: TIME }, detail: "Recovery window ended" },
  ])("uses a factual budget detail without diagnostics: $detail", async ({ run, detail }) => {
    const h = harness({ probe: "dead", run, events: [
      { kind: "text", text: "Private answer" },
      { kind: "tool_result", toolUseId: "tool", content: "Private tool result", isError: true },
    ] });

    expect(await h.recovery.recover({ messageId: "answer", trigger: "boot" }, {})).toBe("finalized");
    expect(h.settlements[0]!.events.at(-1)).toEqual({ kind: "status", code: "run_terminal_recovery_exhausted", label: EXHAUSTED_NOTICE, detail });
  });

  it("does not reuse an earlier attempt's diagnostics as the exhausted detail", async () => {
    const base: AgentEvent[] = [
      { kind: "status", label: "HTTP 503: earlier attempt", detail: "exit code 42, signal none, resumable no" },
      { kind: "status", code: "run_recovering", label: "Continuing…" },
    ];
    const h = harness({ probe: "dead", run: { recoveryCount: RECOVERY_LIMIT, attemptBase: base }, events: [
      ...base, { kind: "text", text: "Saved work" },
    ] });

    expect(await h.recovery.recover({ messageId: "answer", trigger: "boot" }, {})).toBe("finalized");
    expect(h.settlements[0]!.events.at(-1)).toEqual({ kind: "status", code: "run_terminal_recovery_exhausted", label: EXHAUSTED_NOTICE, detail: `Tried ${RECOVERY_LIMIT} times` });
  });
});

describe("durable recovery: stale runs waiting on the owner", () => {
  const card: AgentEvent[] = [
    { kind: "tool_use", id: "copy", name: "credential_copy_from_project", input: {} },
    { kind: "ext", name: "mcp-ui", data: { uri: "ui://tovu/credential-copy/pending" } },
    { kind: "status", code: "tool_progress", label: "Waiting", data: { elapsedSeconds: 60 } },
  ];

  it("says a stale run was waiting for an answer while a card's tool call stayed open", async () => {
    const h = harness({ probe: "dead", events: card, run: { lastProgressAt: TIME - RUN_STALENESS_MS } });

    expect(await h.recovery.recover({ messageId: "answer", trigger: "boot" }, {})).toBe("finalized");
    expect(h.settlements[0]!.events.at(-1)).toEqual({ kind: "status", code: "run_terminal_answer_interrupted", label: AWAITING_ANSWER_NOTICE });
    expect(h.settlements[0]!.events.slice(0, -1)).toEqual(card);
    expect(h.launches).toEqual([]);
  });

  it.each([
    { events: [{ kind: "text", text: "Saved work" }] },
    { events: [...card, { kind: "tool_result", toolUseId: "copy", content: "Copied", isError: false }] },
  ] satisfies { events: AgentEvent[] }[])("keeps the no-progress notice for a stale run with no unanswered card: %j", async ({ events }) => {
    const h = harness({ probe: "dead", events, run: { lastProgressAt: TIME - RUN_STALENESS_MS } });

    expect(await h.recovery.recover({ messageId: "answer", trigger: "boot" }, {})).toBe("finalized");
    expect(h.settlements[0]!.events.at(-1)).toEqual({ kind: "status", code: "run_terminal_recovery_stale", label: SAVED_WORK_NOTICE });
    expect(h.launches).toEqual([]);
  });
});

describe("durable recovery: bridge failure is permanent", () => {
  it.each(["Error: bridge entry point missing", "Error: not logged in"])("finalizes MCP_BRIDGE_UNAVAILABLE once with its own message (%s)", async (reason) => {
    const message = `The assistant's tools did not load (MCP bridge "jini" status: failed). The run was stopped instead of continuing without them. Bridge exited with code 1: ${reason}`;
    const failure = translateRunFrame({ kind: "error", notices, raw: JSON.stringify({ payload: {
      message, error: { code: "MCP_BRIDGE_UNAVAILABLE", message },
    } }) });
    const h = harness({ events: [
      { kind: "status", label: "Agent started" }, ...failure.events,
      { kind: "status", label: "Run failed", detail: "exit code 1, signal none, resumable no" },
    ], probe: "dead" });

    expect(await h.recovery.recover({ messageId: "answer", trigger: "attempt-failed" }, {})).toBe("finalized");
    expect(h.launches).toEqual([]);
    expect(h.settlements).toHaveLength(1);
    expect(h.settlements[0]!.status).toBe("failed");
    expect(h.settlements[0]!.events.at(-1)).toEqual({ kind: "status", code: "run_terminal_bridge_unavailable", label: message, detail: "exit code 1, signal none, resumable no" });
    expect(await h.recovery.recover({ messageId: "answer", trigger: "browser" }, {})).toBe("terminal");
    expect(h.settlements).toHaveLength(1);
  });

  it("still retries an HTTP 429 rate-throttled attempt", async () => {
    const h = harness({ events: [{ kind: "status", label: "HTTP 429: rate limit exceeded" }], probe: "dead" });
    expect(await h.recovery.recover({ messageId: "answer", trigger: "attempt-failed" }, {})).toBe("continued");
    expect(h.launches).toHaveLength(1);
    expect(h.launches[0]!.run.runId).toBe("next");
    expect(h.launches[0]!.run.recoveryCount).toBe(1);
    expect(h.attached).toEqual(["next"]);
    expect(h.settlements).toEqual([]);
  });
});

it("completed_subagent_billing_summary_is_not_executor_failure", async () => {
  const summary = JSON.stringify({ type: "system", subtype: "task_notification", status: "completed", summary: "actual billing isn't verified; OAuth is forbidden here" });
  for (const line of [summary, `${summary}\n${JSON.stringify({ type: "tool_progress", tool_use_id: "tool", elapsed_time_seconds: 60 })}\n`]) {
    const h = harness({ probe: "dead", events: [
      { kind: "raw", line }, { kind: "status", label: "Run failed", detail: "exit code 1" },
    ] });
    expect(await h.recovery.recover({ messageId: "answer", trigger: "attempt-failed" }, {})).toBe("continued");
    expect(h.settlements).toEqual([]);
    expect(h.launches).toHaveLength(1);
  }
  // Filtering a completed summary must not hide an independent executor failure beside it.
  const failed = harness({ probe: "dead", events: [{ kind: "raw", line: `${summary}\nHTTP 403: forbidden` }] });
  expect(await failed.recovery.recover({ messageId: "answer", trigger: "attempt-failed" }, {})).toBe("finalized");
  expect(failed.settlements).toHaveLength(1);
});

it('reports recovery metadata through the typed port without saved answer or diagnostic prose', async () => {
  const sentinel = 'silver wren private basin';
  const h = harness({ probe: 'dead', content: sentinel, events: [{ kind: 'raw', line: sentinel }] });
  expect(await h.recovery.recover({ messageId: 'answer', trigger: 'boot' }, {})).toBe('continued');
  expect(h.launches).toHaveLength(1);
  expect(h.info).toHaveLength(1);
  expect(h.info[0]).toEqual([{ message: '[durable-recovery] Recovery decision.' }, { meta: { runId: 'old', trigger: 'boot', probe: 'dead', decision: 'continued', failureClass: 'retryable' } }]);
  expect(JSON.stringify(h.info)).not.toContain(sentinel);
});

describe("durable recovery: effect order and settled-run guard", () => {
  it("recovers a lost connection by claiming, fencing, launching, then attaching in that order", async () => {
    const h = harness({ probe: "dead", events: [{ kind: "text", text: "Partial" }] });
    expect(await h.recovery.recover({ messageId: "answer", trigger: "boot" }, {})).toBe("continued");
    expect(h.order).toEqual(["probe", "recoveryClock:true", "cancelAttempt", "advance", "launch", "recoveryClock:false", "attach"]);
    expect(h.attached).toEqual(["next"]);
    expect(h.settlements).toEqual([]);
  });

  it("settles a permanent failure once, after fencing the attempt", async () => {
    const h = harness({ probe: "dead", events: [{ kind: "raw", line: "HTTP 403: forbidden" }] });
    expect(await h.recovery.recover({ messageId: "answer", trigger: "attempt-failed" }, {})).toBe("finalized");
    expect(h.order).toEqual(["cancelAttempt", "settle:failed"]);
    expect(await h.recovery.recover({ messageId: "answer", trigger: "attempt-failed" }, {})).toBe("terminal");
    expect(h.order).toEqual(["cancelAttempt", "settle:failed"]);
  });

  it.each(["succeeded", "failed", "canceled"] as const)("leaves a preexisting %s run alone: no probe, claim, fence or re-settlement", async runStatus => {
    const h = harness({ probe: "dead", events: [{ kind: "raw", line: "HTTP 403: forbidden" }], run: { message: { id: "answer", role: "assistant", runId: "old", runStatus, content: "Done", events: [] } } });
    expect(await h.recovery.recover({ messageId: "answer", trigger: "boot" }, {})).toBe("terminal");
    expect(h.order).toEqual([]);
    expect(h.settlements).toEqual([]);
  });
});
