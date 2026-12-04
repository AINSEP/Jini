import { EventEmitter } from "node:events";
import type { Serializable } from "node:child_process";
import { ClientFacingError } from "@jini-ai/core/contracts/server";
import { createRecordingReporter } from "@jini-ai/core/errors/testing";
import { describe, expect, it, vi } from "vitest";
import { createNodeIpcChannel } from "../supervisor-node.js";

class Peer extends EventEmitter {
  connected = true;
  sent: Serializable[] = [];
  other?: Peer;
  send(message: Serializable, callback: (error: Error | null) => void): boolean {
    this.sent.push(message);
    queueMicrotask(() => this.other?.emit("message", message));
    callback(null);
    return true;
  }
}

describe("native inherited IPC", () => {
  it("preserves an explicitly public refusal reason without echoing private handler details", async () => {
    const parent = new Peer(); const child = new Peer(); parent.other = child; child.other = parent;
    const reason = "An older server still owns this scope. Restart the site.";
    const client = createNodeIpcChannel({ peer: parent });
    const server = createNodeIpcChannel({ peer: child }, { handle: async () => {
      throw Object.assign(new Error("private-credential"), { refusalReason: reason });
    } });
    try {
      await expect(client.request({ payload: "register" })).rejects.toMatchObject({ message: reason, refusalReason: reason });
      expect(JSON.stringify(child.sent)).not.toContain("private-credential");
    } finally { client.dispose({}); server.dispose({}); }
  });

  it("ignores malformed or unbounded public refusal reasons", async () => {
    const parent = new Peer(); const child = new Peer(); parent.other = child; child.other = parent;
    const client = createNodeIpcChannel({ peer: parent });
    const server = createNodeIpcChannel({ peer: child }, { handle: async payload => {
      throw Object.assign(new Error("private-credential"), { refusalReason: payload });
    } });
    try {
      for (const reason of ["", 42, "x".repeat(1025)]) {
        await expect(client.request({ payload: reason })).rejects.toThrow("IPC request refused");
      }
      expect(JSON.stringify(child.sent)).not.toContain("private-credential");
    } finally { client.dispose({}); server.dispose({}); }
  });

  it("requests are bound to their child and reject stale replies", async () => {
    const a = new Peer(); const b = new Peer();
    const first = createNodeIpcChannel({ peer: a });
    const second = createNodeIpcChannel({ peer: b });
    const result = first.request({ payload: "private" });
    const envelope = a.sent[0] as { id: string };
    b.emit("message", { jiniIpc: 1, kind: "reply", id: envelope.id, ok: true, payload: "foreign" });
    a.emit("message", { jiniIpc: 1, kind: "reply", id: "stale", ok: true, payload: "stale" });
    a.emit("message", { jiniIpc: 1, kind: "reply", id: envelope.id, ok: true, payload: "own" });
    expect(await result).toBe("own");
    first.dispose({}); second.dispose({});
  });

  it("disconnect releases pending requests without exposing payloads", async () => {
    const peer = new Peer(); const channel = createNodeIpcChannel({ peer });
    const result = channel.request({ payload: { token: "never-in-errors" } });
    peer.connected = false; peer.emit("disconnect");
    await expect(result).rejects.toThrow("IPC disconnected");
    await expect(channel.request({ payload: "never-in-errors" })).rejects.not.toThrow("never-in-errors");
    channel.dispose({});
    expect(peer.listenerCount("message")).toBe(0);
  });

  it("timeouts and capacity bound unavailable main processes", async () => {
    vi.useFakeTimers();
    const peer = new Peer(); const channel = createNodeIpcChannel({ peer }, { timeoutMs: 25, maxPending: 1 });
    try {
      const result = channel.request({ payload: "credential" });
      const rejection = expect(result).rejects.toThrow("IPC request timed out");
      await expect(channel.request({ payload: "overflow" })).rejects.toThrow("IPC capacity");
      await vi.advanceTimersByTimeAsync(25); await rejection;
    } finally { channel.dispose({}); vi.useRealTimers(); }
  });

  it("an oversized request is a capacity error rather than a lost connection", async () => {
    const peer = new Peer(); const channel = createNodeIpcChannel({ peer });
    try {
      await expect(channel.request({ payload: "x".repeat(1024 * 1024) })).rejects.toThrow("IPC envelope too large");
      expect(peer.sent).toHaveLength(0);
    } finally { channel.dispose({}); }
  });

  it("a child handler returns only its result and redacts failures", async () => {
    const parent = new Peer(); const child = new Peer(); parent.other = child; child.other = parent;
    const client = createNodeIpcChannel({ peer: parent });
    const server = createNodeIpcChannel({ peer: child }, { handle: async payload => {
      if (payload === "bad") throw new Error("private-secret");
      return "ready";
    } });
    try {
      expect(await client.request({ payload: "scope" })).toBe("ready");
      await expect(client.request({ payload: "bad" })).rejects.toThrow("IPC request refused");
      expect(JSON.stringify(child.sent)).not.toContain("private-secret");
    } finally { client.dispose({}); server.dispose({}); }
  });

  it("a busy receiver refuses excess work instead of making a live main look disconnected", async () => {
    const parent = new Peer(); const child = new Peer(); parent.other = child; child.other = parent;
    let release!: (value: string) => void;
    const held = new Promise<string>(resolve => { release = resolve; });
    const client = createNodeIpcChannel({ peer: parent });
    const server = createNodeIpcChannel({ peer: child }, { maxPending: 1, handle: () => held });
    try {
      const first = client.request({ payload: "first" });
      await expect(client.request({ payload: "overflow" })).rejects.toThrow("IPC request refused");
      release("ready"); expect(await first).toBe("ready");
    } finally { client.dispose({}); server.dispose({}); }
  });

  it("a synchronous native send failure frees capacity for a second request without leaking diagnostics", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const parent = new Peer(); const child = new Peer(); parent.other = child; child.other = parent;
    const send = vi.spyOn(parent, "send").mockImplementationOnce(() => { throw "native private details"; });
    const client = createNodeIpcChannel({ peer: parent }, { maxPending: 1 });
    const server = createNodeIpcChannel({ peer: child }, { handle: async payload => {
      if (payload !== "retry") throw new Error("unexpected request");
      return "accepted";
    } });
    try {
      await expect(client.request({ payload: "first" })).rejects.toMatchObject({ message: "IPC send failed" });
      expect(vi.getTimerCount()).toBe(0);
      await expect(client.request({ payload: "retry" })).resolves.toBe("accepted");
      expect(parent.sent).toEqual([expect.objectContaining({ kind: "request", payload: "retry" })]);
      expect(vi.getTimerCount()).toBe(0);
    } finally { client.dispose({}); server.dispose({}); send.mockRestore(); vi.useRealTimers(); }
  });

  it("a native send callback error closes the channel and rejects outstanding work", async () => {
    const parent = new Peer();
    const send = vi.spyOn(parent, "send").mockImplementationOnce((_message, callback) => {
      queueMicrotask(() => callback(new Error("native pipe closed")));
      return false;
    });
    const client = createNodeIpcChannel({ peer: parent });
    try {
      await expect(client.request({ payload: "first" })).rejects.toMatchObject({ message: "IPC disconnected" });
      await expect(client.request({ payload: "later" })).rejects.toMatchObject({ message: "IPC disconnected" });
      expect(send.mock.calls.map(([message]) => message)).toEqual([expect.objectContaining({ kind: "request", payload: "first" })]);
      expect(parent.listenerCount("message")).toBe(0);
      expect(parent.listenerCount("disconnect")).toBe(0);
    } finally { client.dispose({}); send.mockRestore(); }
  });
});

it.each([null, undefined, 42, true, 'not an envelope'])(
  'ignores non-object IPC input %s while preserving the next valid request', async malformed => {
    const peer = new Peer();
    const handle = vi.fn(async (payload: unknown) => {
      expect(payload).toBe('probe');
      return 'ready';
    });
    const channel = createNodeIpcChannel({ peer }, { handle });
    try {
      peer.emit('message', malformed);
      peer.emit('message', { jiniIpc: 1, kind: 'request', id: 'valid', payload: 'probe' });
      await new Promise<void>(resolve => { setImmediate(resolve); });
      expect(handle.mock.calls).toEqual([['probe']]);
      expect(peer.sent).toEqual([{ jiniIpc: 1, kind: 'reply', id: 'valid', ok: true, payload: 'ready' }]);
    } finally { channel.dispose({}); }
  },
);

it('a connected peer without a send port rejects requests and releases their timers', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const peer = Object.assign(new EventEmitter(), { connected: true });
  const channel = createNodeIpcChannel({ peer });
  try {
    await expect(channel.request({ payload: 'probe' })).rejects.toEqual(new Error('IPC send failed'));
    expect(vi.getTimerCount()).toBe(0);
  } finally { channel.dispose({}); vi.useRealTimers(); }
  expect(peer.listenerCount('message')).toBe(0);
  expect(peer.listenerCount('disconnect')).toBe(0);
});

it.each(['disconnected', 'disposed', 'send throws'] as const)(
  'releases IPC listeners when a pending handler replies after the peer is %s', async failure => {
    const peer = new Peer();
    let release!: (value: string) => void;
    let entered!: () => void;
    const started = new Promise<void>(resolve => { entered = resolve; });
    const held = new Promise<string>(resolve => { release = resolve; });
    const handle = vi.fn((payload: unknown) => {
      expect(payload).toBe('held');
      entered();
      return held;
    });
    const channel = createNodeIpcChannel({ peer }, { handle });
    const send = vi.spyOn(peer, 'send');
    try {
      peer.emit('message', { jiniIpc: 1, kind: 'request', id: 'held-request', payload: 'held' });
      await started;
      if (failure === 'disconnected') peer.connected = false;
      else if (failure === 'disposed') channel.dispose({});
      else send.mockImplementation(() => { throw new Error('private native failure'); });
      release('ready');
      await new Promise<void>(resolve => { setImmediate(resolve); });
      expect(handle.mock.calls).toEqual([['held']]);
      expect(peer.sent).toEqual([]);
      expect(peer.listenerCount('message')).toBe(0);
      expect(peer.listenerCount('disconnect')).toBe(0);
      await expect(channel.request({ payload: 'later' })).rejects.toEqual(new Error('IPC disconnected'));
    } finally { release('ready'); channel.dispose({}); send.mockRestore(); }
  },
);

it("propagates the handler's reference on the wire and preserves public refusals", async () => {
  const parent = new Peer(); const child = new Peer(); parent.other = child; child.other = parent;
  const errorId = "ERR-0001-0002-0003-0004";
  const { reporter, reports } = createRecordingReporter({ ids: [errorId], iso: "2026-01-01T00:00:00.000Z" });
  const client = createNodeIpcChannel({ peer: parent });
  const server = createNodeIpcChannel({ peer: child }, { reporter, handle: async payload => {
    if (payload === "refuse") throw Object.assign(new Error("private refusal"), { refusalReason: "Open a live session." });
    if (payload === "typed") throw new ClientFacingError({ apiError: { code: "BAD_REQUEST", message: "Choose a live session." } });
    throw new Error("/private/handler");
  } });
  try {
    await expect(client.request({ payload: "bad" })).rejects.toMatchObject({ errorId, message: expect.stringContaining(errorId) });
    await expect(client.request({ payload: "refuse" })).rejects.toMatchObject({ message: "Open a live session." });
    await expect(client.request({ payload: "typed" })).rejects.toMatchObject({ message: "Choose a live session." });
    expect(JSON.stringify(child.sent)).not.toContain("/private/handler");
    expect(child.sent[0]).toMatchObject({ kind: "reply", ok: false, errorId });
    expect(reports.map(report => report.context.incidentId)).toEqual([errorId]);
  } finally { client.dispose({}); server.dispose({}); }
});

it("reports an unexpected reply send failure once and clears outgoing requests", async () => {
  const peer = new Peer();
  const errorId = "ERR-0001-0002-0003-0004";
  const { reporter, reports } = createRecordingReporter({ ids: [errorId], iso: "2026-01-01T00:00:00.000Z" });
  const send = peer.send.bind(peer);
  vi.spyOn(peer, "send").mockImplementation((message, callback) => {
    if ((message as { kind?: string }).kind !== "reply") return send(message, callback);
    queueMicrotask(() => callback(new Error("/private/reply")));
    return false;
  });
  const channel = createNodeIpcChannel({ peer }, { reporter, handle: async () => "ready" });
  try {
    const pending = channel.request({ payload: "probe" });
    peer.emit("message", { jiniIpc: 1, kind: "request", id: "incoming", payload: "probe" });
    await expect(pending).rejects.toThrow("IPC disconnected");
    expect(peer.listenerCount("message")).toBe(0);
    expect(reports.map(report => report.context.operation)).toEqual(["ipc.native.transport"]);
  } finally { channel.dispose({}); }
});
