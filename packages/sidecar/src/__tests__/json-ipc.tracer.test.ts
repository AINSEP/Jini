import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createJsonIpcServer, createJsonIpcTracer, requestJsonIpc } from "../json-ipc.js";

/** An injected tracer owns its gate (read from its own env) and its own id sequence. */
type Trace = { event: string; traceId?: string };

let root: string;
let traces: Trace[];
let previousTrace: string | undefined;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "jini-ipc-tracer-"));
  traces = [];
  previousTrace = process.env.JINI_JSON_IPC_TRACE;
  delete process.env.JINI_JSON_IPC_TRACE;
  vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
    if (args[0] === "[jini sidecar] json ipc trace") traces.push(args[1] as Trace);
  });
});

afterEach(async () => {
  vi.restoreAllMocks();
  if (previousTrace === undefined) delete process.env.JINI_JSON_IPC_TRACE;
  else process.env.JINI_JSON_IPC_TRACE = previousTrace;
  await rm(root, { force: true, recursive: true });
});

describe("createJsonIpcTracer", () => {
  it("numbers trace ids per tracer and reads the gate live from its injected env", () => {
    const env: NodeJS.ProcessEnv = {};
    const first = createJsonIpcTracer({}, { env });
    const second = createJsonIpcTracer({}, { env });
    expect([first.nextTraceId(), first.nextTraceId(), second.nextTraceId()])
      .toEqual([`ipc-${process.pid}-1`, `ipc-${process.pid}-2`, `ipc-${process.pid}-1`]);
    expect(first.enabled()).toBe(false);
    env.JINI_JSON_IPC_TRACE = "true";
    expect(first.enabled()).toBe(true);
    env.JINI_JSON_IPC_TRACE = "0";
    expect(first.enabled()).toBe(false);
  });

  it("server and client trace through the injected tracer even when process.env leaves tracing off", async () => {
    const tracer = createJsonIpcTracer({}, { env: { JINI_JSON_IPC_TRACE: "1" } });
    const socketPath = join(root, "tracer.sock");
    const server = await createJsonIpcServer({ handler: async () => "ok", socketPath }, { tracer });
    try {
      await expect(requestJsonIpc({ socketPath, payload: { type: "PING" } }, { tracer })).resolves.toBe("ok");
    } finally {
      await server.close();
    }
    const clientId = traces.find((trace) => trace.event === "client.connect_start")?.traceId;
    const serverId = traces.find((trace) => trace.event === "server.connection")?.traceId;
    expect(new Set([clientId, serverId])).toEqual(new Set([`ipc-${process.pid}-1`, `ipc-${process.pid}-2`]));
    expect(traces.some((trace) => trace.event === "server.handler_success")).toBe(true);
  });
});
