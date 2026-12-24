import type { ServerLogEntry } from "@jini-ai/core/contracts/site/platform-server-logs";
import { expect, it } from "vitest";

import { installConsoleTee } from "../../console-tee.js";
import { createLogBuffer } from "../../log-buffer.js";
import { readToolRunners } from "../../read-tools.js";
import { parseServerLogFilters, readServerLogs } from "../read-server-logs.js";

const line = (seq: number, at: number, message: string, ids: Partial<ServerLogEntry> = {}): ServerLogEntry =>
  ({ seq, at: new Date(at).toISOString(), level: "info", source: "server", message, ...ids });

const entries = [
  line(1, 1_000, "started"),
  line(2, 2_000, "request failed", { traceId: "trace-1", runId: "run-1" }),
  line(3, 3_000, "saved as ERR-1"),
];
const logs = { read: () => ({ entries, capturing: true }) };
const found = (raw: Record<string, unknown>) =>
  readServerLogs({ logs }, parseServerLogFilters({ raw })).entries.map(entry => entry.seq);

it("narrows by error id, carried or named, and by run and trace id", () => {
  expect(found({ errorId: "ERR-1" })).toEqual([3]);
  expect(found({ runId: "run-1" })).toEqual([2]);
  expect(found({ traceId: "trace-1" })).toEqual([2]);
});

it("keeps the ids the host gives each captured line", () => {
  const buffer = createLogBuffer();
  const silent = (..._args: unknown[]) => undefined;
  const target = { debug: silent, log: silent, info: silent, warn: silent, error: silent };
  const uninstall = installConsoleTee({ buffer }, { target, correlate: () => ({ errorId: "ERR-1", runId: "run-1" }) });
  target.error("boom");
  uninstall();
  expect(buffer.entries()[0]).toMatchObject({ message: "boom", errorId: "ERR-1", runId: "run-1" });
});

it("gives a looked-up error the lines naming it or its trace, else those around it", async () => {
  const row = (errorId: string, traceId: string | null) => ({ errorId, traceId, at: 1_200 });
  const lookup = async (errorId: string, traceId: string | null) => {
    const reader = { readError: async () => ({ row: row(errorId, traceId), outcome: "found" }) };
    const runners = readToolRunners({ reader: reader as never, serverLogs: logs });
    const answer = await runners.get("observability_read_error")!({ errorId });
    return (answer as { serverLogs: { matchedBy: string; entries: ServerLogEntry[] } }).serverLogs;
  };
  expect(await lookup("ERR-1", "trace-1")).toMatchObject({ matchedBy: "id", entries: [{ seq: 2 }, { seq: 3 }] });
  expect(await lookup("ERR-9", null)).toMatchObject({ matchedBy: "time", entries: [{ seq: 1 }, { seq: 2 }, { seq: 3 }] });
});
