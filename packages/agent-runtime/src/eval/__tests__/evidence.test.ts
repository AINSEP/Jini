import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { summarizeEvalReport, check, dumpEvidence, filesContaining, recordErrorsShown, runEvents, type EvalEvidenceReaders, type EvalEvidenceSink } from "../index.js";
import { scenario } from "../scenario.js";

function evidenceFixture() {
  const s = scenario({
    id: "test",
    chat: {
      send: async () => {}, open: async () => {}, newConversation: async () => {},
      assistantIds: async () => [], status: async () => null, runId: async () => null,
      conversationId: async () => null, actionCards: async () => [], consent: async () => null,
    },
    toolAttempts: async () => { throw new Error("no audit DB"); },
  });
  const readers: EvalEvidenceReaders = {
    events: async () => "event ID-34",
    persisted: async (id) => {
      if (id === "closed") throw new Error("page closed");
      return ["reply ID-56"];
    },
    transcript: async () => { throw new Error("page closed"); },
    screenshot: async () => Uint8Array.of(1, 2),
    errorTexts: async () => ["error ID-12", "error ID-12"],
    pageText: async () => "page ID-01",
  };
  const sink = {
    appendError: vi.fn(),
    attach: vi.fn(async () => {}),
    annotate: vi.fn(),
    copyHostLogs: vi.fn(),
  } satisfies EvalEvidenceSink;
  return { s, readers, sink, incidentIds: (text: string) => text.match(/ID-\d+/g) ?? [] };
}

it("attaches gathered evidence before copying host logs and annotates incidents", async () => {
  const { s, readers, sink, incidentIds } = evidenceFixture();
  s.runIds.add("__proto__");
  s.conversationIds.add("open");
  s.conversationIds.add("closed");
  await recordErrorsShown({ scenario: s, readers, sink, incidentIds });
  expect(sink.appendError).toHaveBeenCalledExactlyOnceWith({ scenario: "test", text: "error ID-12" });
  check({ sink, description: "saved reply" });
  await dumpEvidence({ scenario: s, readers, sink, incidentIds });
  expect(sink.annotate.mock.calls).toEqual([
    [{ type: "saved-state", description: "saved reply" }],
    [{ type: "incidents", description: "ID-01 ID-12 ID-56 ID-34" }],
  ]);
  expect(sink.attach.mock.calls).toEqual([
    [{
      name: "test-transcript.json",
      contentType: "application/json",
      body: JSON.stringify({
        scenario: "test", turns: 0, runIds: ["__proto__"], conversationIds: ["open", "closed"],
        cardsSeen: [], incidents: ["ID-01", "ID-12", "ID-56", "ID-34"],
        transcript: null, persisted: { open: ["reply ID-56"], closed: null },
        toolAttempts: "unavailable: Error: no audit DB", runEvents: { ["__proto__"]: "event ID-34" },
      }, null, 2),
    }],
    [{ name: "test-final.png", contentType: "image/png", body: Uint8Array.of(1, 2) }],
  ]);
  expect(sink.copyHostLogs).toHaveBeenCalledTimes(1);
});

it("caps replay evidence and aborts a stalled read after five seconds", async () => {
  expect((await runEvents({ runId: "1", read: async () => "x".repeat(2_000_010) })).length).toBe(2_000_000);
  expect(await runEvents({ runId: "1", read: async () => { throw new Error("closed"); } })).toBe("events unavailable: Error: closed");
  vi.useFakeTimers();
  try {
    const aborted: string[] = [];
    const replay = runEvents({
      runId: "slow",
      read: (id, signal) => new Promise(() => signal.addEventListener("abort", () => { aborted.push(id); })),
    });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(await replay).toMatch(/^events unavailable: .*AbortError/);
    expect(aborted).toEqual(["slow"]);
  } finally {
    vi.useRealTimers();
  }
});

it("matches bounded text files while skipping database artifacts and hidden dependency trees", () => {
  const root = mkdtempSync(join(tmpdir(), "eval-evidence-"));
  try {
    for (const dir of [".git", "node_modules", "nested"]) {
      mkdirSync(join(root, dir));
      writeFileSync(join(root, dir, "match.txt"), "find me");
    }
    writeFileSync(join(root, "match.db"), "find me");
    writeFileSync(join(root, "large.txt"), "find me".padEnd(2_000_000));
    writeFileSync(join(root, "near.txt"), "find");
    expect(filesContaining({ root, needle: "find me" })).toEqual([join(root, "nested", "match.txt")]);
    expect(filesContaining({ root, needle: "find me" }, { depth: 0 })).toEqual([]);
    expect(filesContaining({ root: join(root, "missing"), needle: "find me" })).toEqual([]);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

it("uses final test results, fixme precedence, and reports run failures on missing or empty input", () => {
  const data = {
    suites: [{
      suites: [{ specs: [{ title: "fast | case", tests: [{ status: "expected" }] }] }],
      specs: [
        { title: "setup", tests: [{ status: "skipped" }] },
        { title: "known", tests: [{ status: "skipped", annotations: [{ type: "fixme", description: "tracked" }] }] },
        { title: "unexpected", tests: [{
          status: "unexpected",
          annotations: [{ type: "saved-state", description: "old check" }],
          results: [
            { errors: [{ message: "first attempt" }] },
            { annotations: [{ type: "saved-state", description: "new check" }, { type: "incidents", description: "ID-01" }],
              errors: [{ message: "\x1b[32mfailed\x1b[0m\nstack" }] },
          ],
        }] },
      ],
    }],
  };
  const summary = summarizeEvalReport({ report: data, title: "Eval", model: "fixture" });
  expect(summary.ok).toBe(false);
  expect(summary.markdown).toContain("## Eval (fixture)\n\n1/4 passed.");
  expect(summary.markdown).toContain("| fast \\| case | pass |  | none |");
  expect(summary.markdown).toContain("| known | fixme | tracked | none |");
  expect(summary.markdown).toContain("| unexpected | FAIL | new check: failed | ID-01 |");
  expect(summarizeEvalReport({ title: "Eval", report: { suites: [] } }).ok).toBe(false);
  expect(summarizeEvalReport({ title: "Eval", report: undefined, reportPath: "results.json" })).toEqual({
    markdown: "## Eval\n\nNo test JSON report at \`results.json\`: the suite did not run.\n", ok: false, rows: [],
  });
  expect(summarizeEvalReport({ title: "Eval", report: { suites: [{ specs: data.suites.flatMap((suite) => suite.specs).slice(0, 2) }] } }).ok).toBe(true);
});

it("keeps transcript and annotations when optional browser evidence is unavailable", async () => {
  const { s, readers, sink, incidentIds } = evidenceFixture();
  readers.pageText = async () => { throw new Error("closed"); };
  readers.errorTexts = async () => [];
  readers.screenshot = async () => { throw new Error("closed"); };
  await recordErrorsShown({ scenario: s, readers, sink, incidentIds });
  const { copyHostLogs: _copyHostLogs, ...minimalSink } = sink;
  await dumpEvidence({ scenario: s, readers, sink: minimalSink, incidentIds });
  expect(sink.attach).toHaveBeenCalledTimes(1);
  expect(sink.appendError).toHaveBeenCalledTimes(0);
  expect(sink.annotate).toHaveBeenCalledExactlyOnceWith({ type: "incidents", description: "none" });
});

it("ignores a dangling artifact link and propagates trying to scan a file as a directory", () => {
  const dir = mkdtempSync(join(tmpdir(), "eval-broken-evidence-"));
  try {
    const file = join(dir, "text");
    writeFileSync(file, "match");
    symlinkSync(join(dir, "missing"), join(dir, "dangling"));
    expect(filesContaining({ root: dir, needle: "match" })).toEqual([file]);
    expect(() => filesContaining({ root: file, needle: "match" })).toThrow(/ENOTDIR/);
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
});

it("reports setup failures lacking a final result or check annotation", () => {
  const summary = summarizeEvalReport({
    title: "Eval", report: { suites: [{ specs: [
      { title: "no results", tests: [{}] },
      { title: "no description", tests: [{ results: [{ errors: [{}] }] }] },
      { title: "no annotations", tests: [{ status: "skipped", annotations: [{ type: "fixme" }] }] },
      { title: "no tests" },
    ] }] },
  });
  expect(summary.rows).toEqual([
    { title: "no results", failed: "setup: ", incidents: "none", status: "FAIL" },
    { title: "no description", failed: "setup: ", incidents: "none", status: "FAIL" },
    { title: "no annotations", failed: "", incidents: "none", status: "fixme" },
  ]);
  expect(summary.ok).toBe(false);
  expect(summarizeEvalReport({ report: undefined, title: "Eval" }).markdown).toContain("No test JSON report:");
});
