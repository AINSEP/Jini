import { EventEmitter } from "node:events";
import type { Serializable } from "node:child_process";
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

it('ignores malformed envelopes while allowing the pending request to receive its own valid reply', async () => {
  const peer = new Peer();
  const channel = createNodeIpcChannel({ peer });
  try {
    const pending = channel.request({ payload: 'hello' });
    const { id } = peer.sent[0] as { id: string };
    for (const message of [null, 'reply', {}, { jiniIpc: 2, id, kind: 'reply' }, { jiniIpc: 1, id: 3, kind: 'reply' }, { jiniIpc: 1, id }]) {
      peer.emit('message', message);
    }
    peer.emit('message', { jiniIpc: 1, id, kind: 'reply', ok: true, payload: 'accepted' });
    expect(await pending).toBe('accepted');
    expect(peer.sent).toEqual([{ jiniIpc: 1, id, kind: 'request', payload: 'hello' }]);
  } finally { channel.dispose({}); }
});

it('a connected peer without send rejects the request and releases its pending slot', async () => {
  const events = new EventEmitter();
  const peer = { connected: true, on: events.on.bind(events), removeListener: events.removeListener.bind(events) };
  const channel = createNodeIpcChannel({ peer }, { maxPending: 1 });
  try {
    await expect(channel.request({ payload: 'first' })).rejects.toThrow('IPC send failed');
    await expect(channel.request({ payload: 'second' })).rejects.toThrow('IPC send failed');
  } finally { channel.dispose({}); }
  expect(events.listenerCount('message')).toBe(0);
  expect(events.listenerCount('disconnect')).toBe(0);
});

it('disposes a late reply when the pipe closes before its disconnect notification arrives', async () => {
  const parent = new Peer(); const child = new Peer(); parent.other = child; child.other = parent;
  let begin!: () => void;
  let release!: (value: string) => void;
  const started = new Promise<void>(resolve => { begin = resolve; });
  const held = new Promise<string>(resolve => { release = resolve; });
  const client = createNodeIpcChannel({ peer: parent });
  const server = createNodeIpcChannel({ peer: child }, { handle: async payload => {
    if (payload !== 'first') throw new Error('Unexpected request');
    begin(); return held;
  } });
  try {
    const rejected = expect(client.request({ payload: 'first' })).rejects.toThrow('IPC disconnected');
    await started;
    parent.connected = false; parent.emit('disconnect');
    // A native pipe can close while its async handler is still working, before notification delivery.
    child.connected = false;
    release('late');
    await rejected;
    await vi.waitFor(() => expect(child.listenerCount('message')).toBe(0));
    expect(child.sent).toEqual([]);
    expect(child.listenerCount('disconnect')).toBe(0);
  } finally { release('late'); client.dispose({}); server.dispose({}); }
});
