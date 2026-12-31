import { EventEmitter } from "node:events";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { TranscriptionPort, TranscriptionStreamRequest } from "../../../index.js";
import { createSpeechBridge } from "../preload/speech-bridge.js";
import { registerNativeSpeechIpc, type NativeSpeechIpcMain } from "../index.js";

const NS = "test";
const messages = {
  senderRefused: "refused", invalidRate: "rate", invalidSamples: "samples", missingSenderGuard: "guard",
  tooManySamples: () => "many",
};

/** A recognizer that reports how much audio each stream was given. */
function fakePort() {
  const streams: Array<TranscriptionStreamRequest & { heard: number[]; cancel: ReturnType<typeof vi.fn> }> = [];
  const port: TranscriptionPort = {
    isAvailable: async () => ({ available: true }),
    transcribe: async () => ({ text: "from the recording", elapsedMs: 1 }),
    openStream: async (request) => {
      const stream = { ...request, heard: [] as number[], cancel: vi.fn() };
      streams.push(stream);
      return {
        write: (samples) => { stream.heard.push(...samples); },
        finish: async () => ({ text: `heard ${stream.heard.length}`, elapsedMs: 1 }),
        cancel: stream.cancel,
      };
    },
  };
  return { port, streams };
}

type Handler = (event: unknown, ...args: unknown[]) => unknown;

/** A window: its sender, its partial messages and a renderer bridge wired to the main handlers. */
function fakeWindow(handlers: Map<string, Handler>, url = "app://trusted") {
  const listeners = new Set<(payload: unknown) => void>();
  const sent: unknown[] = [];
  const sender = Object.assign(new EventEmitter(), {
    isDestroyed: () => false,
    send: (_channel: string, payload: unknown) => { sent.push(payload); for (const listener of listeners) listener(payload); },
  });
  const event = { senderFrame: { url }, sender };
  const invoke = async (channel: string, ...args: unknown[]) => handlers.get(channel)!(event, ...args);
  const bridge = createSpeechBridge({
    channelNamespace: NS,
    ipcRenderer: {
      invoke: ({ channel }, { args = [] } = {}) => invoke(channel, ...args),
      on: ({ listener }) => { listeners.add(listener); return () => listeners.delete(listener); },
    },
  });
  return { sender, sent, listeners, invoke, bridge };
}

function main(options: Parameters<typeof registerNativeSpeechIpc>[1] = {}, fake = fakePort()) {
  const handlers = new Map<string, Handler>();
  const ipcMain: NativeSpeechIpcMain = {
    handle: (channel, listener) => { handlers.set(channel, listener as Handler); },
    removeHandler: (channel) => { handlers.delete(channel); },
  };
  const dispose = registerNativeSpeechIpc({
    ipcMain, port: fake.port, host: { channelNamespace: NS, messages },
    isTrustedSender: ({ senderUrl }) => senderUrl === "app://trusted",
  }, options);
  return { ...fake, handlers, dispose };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const open = (window: ReturnType<typeof fakeWindow>, onPartial = vi.fn()) => window.bridge.openStream!({ sampleRate: 48000, onPartial });

afterEach(() => vi.useRealTimers());

describe("live recognition over speech IPC", () => {
  it("carries audio to the recognizer and words back to the window that is recording", async () => {
    const { handlers, streams } = main();
    const [mine, other] = [fakeWindow(handlers), fakeWindow(handlers)];
    const onPartial = vi.fn();
    const stream = (await open(mine, onPartial))!;
    stream.write(new Float32Array([1, 2]));
    stream.write(new Float32Array(100_000));
    await settle();
    streams[0]!.onPartial("good morning");
    expect(onPartial).toHaveBeenCalledExactlyOnceWith("good morning");
    expect(other.sent).toEqual([]);
    await expect(stream.finish()).resolves.toEqual({ text: "heard 100002", elapsedMs: 1 });
    expect(mine.listeners.size).toBe(0);
  });

  it("refuses an untrusted page on every channel, and another window's stream", async () => {
    const { handlers, streams } = main();
    const owner = fakeWindow(handlers);
    const id = await owner.invoke("test:streamStart", 48000);
    const stranger = fakeWindow(handlers, "https://elsewhere.example");
    for (const channel of ["test:streamStart", "test:streamAudio", "test:streamFinish", "test:streamCancel"]) {
      await expect(stranger.invoke(channel, id, new Float32Array(1))).rejects.toThrow("refused");
    }
    const other = fakeWindow(handlers);
    await expect(other.invoke("test:streamAudio", id, new Float32Array(1))).resolves.toBe(false);
    await other.invoke("test:streamCancel", id);
    await expect(other.invoke("test:streamFinish", id)).rejects.toThrow("could not be transcribed");
    expect(streams[0]!.heard).toEqual([]);
    expect(streams[0]!.cancel).not.toHaveBeenCalled();
    await expect(owner.invoke("test:streamStart", 1)).rejects.toThrow("rate");
    await expect(owner.invoke("test:streamAudio", id, [Number.NaN])).rejects.toThrow("samples");
  });

  it("never lets the words of one hold reach the next", async () => {
    const { handlers, streams } = main();
    const window = fakeWindow(handlers);
    const [heardFirst, heardSecond] = [vi.fn(), vi.fn()];
    await open(window, heardFirst);
    await open(window, heardSecond);
    expect(streams[0]!.cancel).toHaveBeenCalledTimes(1);
    streams[0]!.onPartial("old words");
    streams[1]!.onPartial("new words");
    expect(heardFirst).not.toHaveBeenCalled();
    expect(heardSecond).toHaveBeenCalledExactlyOnceWith("new words");
  });

  it("lets a released recording finish while the next hold starts", async () => {
    const fake = fakePort();
    let release!: () => void;
    const openStream = fake.port.openStream!;
    fake.port.openStream = async (request) => {
      const stream = (await openStream(request))!;
      return { ...stream, finish: () => new Promise((resolve) => { release = () => resolve({ text: "first", elapsedMs: 1 }); }) };
    };
    const { handlers, streams } = main({}, fake);
    const window = fakeWindow(handlers);
    const first = (await open(window))!.finish();
    await settle();
    await open(window);
    expect(streams[0]!.cancel).not.toHaveBeenCalled();
    release();
    await expect(first).resolves.toEqual({ text: "first", elapsedMs: 1 });
  });

  it.each(["did-navigate", "render-process-gone", "destroyed"])("releases the recognizer when the page goes away: %s", async (event) => {
    const { handlers, streams } = main();
    const window = fakeWindow(handlers);
    await open(window);
    window.sender.emit(event);
    expect(streams[0]!.cancel).toHaveBeenCalledTimes(1);
  });

  it("releases a recognizer that opens after its page has reloaded", async () => {
    const { handlers, streams } = main();
    const window = fakeWindow(handlers);
    const id = window.invoke("test:streamStart", 48000);
    window.sender.emit("did-navigate");
    await expect(id).resolves.toBeNull();
    expect(streams[0]!.cancel).toHaveBeenCalledTimes(1);
  });

  it("limits how much audio one message, one stream and a burst may carry", async () => {
    let now = 0;
    const { handlers, streams } = main({ maxSamples: 200_000, now: () => now });
    const window = fakeWindow(handlers);
    const id = await window.invoke("test:streamStart", 48000);
    await expect(window.invoke("test:streamAudio", id, new Float32Array(65_537))).rejects.toThrow("many");
    for (let i = 0; i < 3; i += 1) await expect(window.invoke("test:streamAudio", id, new Float32Array(65_536))).resolves.toBe(true);
    await expect(window.invoke("test:streamAudio", id, new Float32Array(65_536))).resolves.toBe(false);
    expect(streams[0]!.cancel).toHaveBeenCalledTimes(1);

    // 8 kHz allows a minute in hand: tiny messages are charged too, so a flood of them ends.
    const slow = await window.invoke("test:streamStart", 8000);
    let accepted = 0;
    while (await window.invoke("test:streamAudio", slow, new Float32Array(1))) accepted += 1;
    expect(accepted).toBe(Math.floor((8000 * 60) / 256));
    // Time passing is what earns more.
    now += 1000;
    const later = await window.invoke("test:streamStart", 8000);
    await expect(window.invoke("test:streamAudio", later, new Float32Array(1))).resolves.toBe(true);
  });

  it("bounds the number of streams across windows and drops a silent one", async () => {
    vi.useFakeTimers();
    const { handlers, streams } = main();
    const windows = Array.from({ length: 9 }, () => fakeWindow(handlers));
    const ids = [];
    for (const window of windows) ids.push(await window.invoke("test:streamStart", 48000));
    expect(ids.slice(0, 8).every((id) => typeof id === "string")).toBe(true);
    expect(ids[8]).toBeNull();
    await vi.advanceTimersByTimeAsync(15_000);
    expect(streams.every((stream) => stream.cancel.mock.calls.length === 1)).toBe(true);
  });

  it("cancels on request, on disposal and when quitting removes the handlers", async () => {
    const { handlers, streams, dispose } = main();
    const [one, two] = [fakeWindow(handlers), fakeWindow(handlers)];
    (await open(one))!.cancel();
    await settle();
    await open(two);
    dispose();
    expect(streams.map((stream) => stream.cancel.mock.calls.length)).toEqual([1, 1]);
    expect([...handlers.keys()]).toEqual([]);
    expect(two.sender.listenerCount("did-navigate")).toBe(0);
  });

  it.each([
    ["the recognizer cannot stream", async () => undefined],
    ["opening it fails", async () => { throw new Error("/private/path"); }],
  ])("answers that there is no stream when %s", async (_name, openStream) => {
    const fake = fakePort();
    fake.port.openStream = openStream;
    const { handlers } = main({}, fake);
    await expect(open(fakeWindow(handlers))).resolves.toBeUndefined();
  });

  it("has no stream with a main process that predates it", async () => {
    await expect(open(fakeWindow(new Map()))).resolves.toBeUndefined();
  });
});

it("calls a host's ipc port as methods, so one written as a class keeps its state", async () => {
  class Port {
    readonly calls: string[] = [];
    async invoke({ channel }: { channel: string }) {
      this.calls.push(channel);
      return channel.endsWith("streamStart") ? "id" : true;
    }
    on({ channel }: { channel: string; listener: (payload: unknown) => void }) {
      this.calls.push(channel);
      return () => {};
    }
  }
  const port = new Port();
  const stream = await createSpeechBridge({ channelNamespace: NS, ipcRenderer: port }).openStream!({ sampleRate: 48000, onPartial: () => {} });
  stream!.cancel();
  expect(port.calls).toEqual(["test:streamStart", "test:streamPartial", "test:streamCancel"]);
});
