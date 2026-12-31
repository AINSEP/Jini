import { EventEmitter } from "node:events";
import { afterEach, describe, expect, it, vi } from "vitest";
import { openHelperStream, type HelperStreamLimits, type HelperStreamProcess } from "../speech-stream.js";
import { audioFrame, endFrame } from "../speech-stream-protocol.js";

/** A helper process that records what it is given and says what the test tells it to. */
export function fakeHelper() {
  const written: Uint8Array[] = [];
  const stdin = Object.assign(new EventEmitter(), {
    writableLength: 0, ended: false,
    write(data: Uint8Array) { written.push(data); return true; },
    end() { this.ended = true; },
  });
  const stdout = Object.assign(new EventEmitter(), { setEncoding: () => {} });
  const child = Object.assign(new EventEmitter(), { stdin, stdout, kill: vi.fn(() => true) });
  const say = (...messages: object[]) => stdout.emit("data", messages.map((message) => `${JSON.stringify(message)}\n`).join(""));
  return { child: child as unknown as HelperStreamProcess, emitter: child, stdin, stdout, written, say };
}

function open(helper = fakeHelper(), limits: HelperStreamLimits = {}) {
  const onPartial = vi.fn();
  const spawn = vi.fn(() => helper.child);
  const opened = openHelperStream({ spawn, file: "helper", args: ["stream", "en-US", "48000"], onPartial }, limits);
  return { helper, onPartial, spawn, opened };
}

async function ready(limits: HelperStreamLimits = {}) {
  const session = open(fakeHelper(), limits);
  session.helper.say({ type: "ready" });
  return { ...session, stream: (await session.opened)! };
}

afterEach(() => vi.useRealTimers());

describe("live recognition through a helper process", () => {
  it("frames the audio, reports partials and returns the final transcript once", async () => {
    const { helper, onPartial, stream, spawn } = await ready();
    expect(spawn).toHaveBeenCalledWith({ file: "helper", args: ["stream", "en-US", "48000"] });
    stream.write(new Float32Array([0.5, -0.5]));
    expect([...helper.written[0]!.slice(0, 5)]).toEqual([0x41, 8, 0, 0, 0]);
    expect(new Float32Array(helper.written[0]!.slice(5).buffer)).toEqual(new Float32Array([0.5, -0.5]));
    // One message split across reads, then two in one read.
    helper.stdout.emit("data", '{"type":"partial","te');
    helper.stdout.emit("data", 'xt":"good"}\n{"type":"partial","text":"good morning"}\n');
    expect(onPartial.mock.calls).toEqual([["good"], ["good morning"]]);
    const result = stream.finish();
    expect(stream.finish()).toBe(result);
    expect(helper.written.at(-1)).toEqual(endFrame());
    expect(helper.stdin.ended).toBe(true);
    helper.say({ type: "final", text: "Good morning.", elapsedMs: 9 });
    await expect(result).resolves.toEqual({ text: "Good morning.", elapsedMs: 9 });
    expect(helper.child.kill).toHaveBeenCalledTimes(1);
    helper.say({ type: "partial", text: "late" });
    stream.write(new Float32Array(1));
    expect(onPartial).toHaveBeenCalledTimes(2);
    expect(helper.written).toHaveLength(2);
    expect(audioFrame(new Float32Array(0))).toHaveLength(5);
  });

  it.each([
    ["an older helper that does not know the command", (h: ReturnType<typeof fakeHelper>) => h.say({ ok: false, error: "unknown subcommand: stream" })],
    ["a helper that exits first", (h: ReturnType<typeof fakeHelper>) => h.emitter.emit("close")],
    ["a helper that cannot be run", (h: ReturnType<typeof fakeHelper>) => h.emitter.emit("error")],
    ["a helper that refuses", (h: ReturnType<typeof fakeHelper>) => h.say({ type: "error", error: "no-recognizer-for-locale" })],
    ["a helper that prints prose", (h: ReturnType<typeof fakeHelper>) => h.stdout.emit("data", "hello\n")],
  ])("is not available from %s, and leaves no process", async (_name, act) => {
    const { helper, opened } = open();
    act(helper);
    await expect(opened).resolves.toBeUndefined();
    expect(helper.child.kill).toHaveBeenCalledWith("SIGKILL");
  });

  it("is not available when the process cannot be started", async () => {
    await expect(openHelperStream({ spawn: () => { throw new Error("EACCES"); }, file: "h", args: [], onPartial: () => {} }))
      .resolves.toBeUndefined();
  });

  it("gives up on a helper that never gets ready", async () => {
    vi.useFakeTimers();
    const { helper, opened } = open(fakeHelper(), { readyTimeoutMs: 100 });
    await vi.advanceTimersByTimeAsync(100);
    await expect(opened).resolves.toBeUndefined();
    expect(helper.child.kill).toHaveBeenCalled();
  });

  it.each([
    ["crashes while the key is held", (h: ReturnType<typeof fakeHelper>) => h.emitter.emit("close")],
    ["closes its input", (h: ReturnType<typeof fakeHelper>) => h.stdin.emit("error")],
    ["answers before the recording has ended", (h: ReturnType<typeof fakeHelper>) => h.say({ type: "final", text: "x", elapsedMs: 1 })],
    ["prints an incomplete message", (h: ReturnType<typeof fakeHelper>) => h.say({ type: "partial" })],
    ["prints an endless line", (h: ReturnType<typeof fakeHelper>) => h.stdout.emit("data", "x".repeat(1_000_001))],
  ])("rejects the transcript when the helper %s", async (_name, act) => {
    const { helper, stream } = await ready();
    act(helper);
    await expect(stream.finish()).rejects.toThrow("stopped");
    expect(helper.child.kill).toHaveBeenCalled();
  });

  it("gives up on a final transcript that never comes", async () => {
    vi.useFakeTimers();
    const { stream } = await ready({ finalTimeoutMs: 50 });
    const result = expect(stream.finish()).rejects.toThrow("stopped");
    await vi.advanceTimersByTimeAsync(50);
    await result;
  });

  it("stops when the helper does not keep up, and on cancel", async () => {
    const slow = await ready({ maxBufferedBytes: 10 });
    slow.helper.stdin.writableLength = 11;
    slow.stream.write(new Float32Array(1));
    expect(slow.helper.written).toHaveLength(0);
    await expect(slow.stream.finish()).rejects.toThrow("stopped");

    const cancelled = await ready();
    cancelled.stream.cancel();
    cancelled.stream.cancel();
    expect(cancelled.helper.child.kill).toHaveBeenCalledTimes(1);
    await expect(cancelled.stream.finish()).rejects.toThrow("stopped");
  });
});
