import { describe, expect, it, vi } from "vitest";
import { registerEncodedAudioIpc, type EncodedAudioIpcMain } from "../index.js";

const messages = {
  senderRefused: "refused", missingSenderGuard: "no guard", invalidAudio: "bad audio",
  invalidProvider: "bad provider", cancelled: "cancelled", tooLarge: () => "too large",
};

describe("encoded audio IPC", () => {
  it("passes the chosen provider through and aborts when the sender window closes", async () => {
    let listener!: Parameters<EncodedAudioIpcMain["handle"]>[1];
    let destroy!: () => void;
    const transcribe = vi.fn((_request: { signal: AbortSignal }) => new Promise<never>(() => {}));
    registerEncodedAudioIpc({
      ipcMain: { handle: (_channel, handler) => { listener = handler; } },
      isTrustedSender: () => true, channelNamespace: "test", transcribe, messages,
    });
    const event = {
      senderFrame: { url: "app://index" },
      sender: { isDestroyed: () => false, once: (_name: string, abort: () => void) => { destroy = abort; }, removeListener: vi.fn() },
    };
    const bytes = new Uint8Array([1]);

    const pending = listener(event, bytes, "audio/webm", "cloud") as Promise<unknown>;
    destroy();

    await expect(pending).rejects.toThrow("cancelled");
    expect(transcribe).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ bytes, mimeType: "audio/webm", provider: "cloud" }));
    expect(transcribe.mock.calls[0]![0].signal.aborted).toBe(true);
    expect(() => listener(event, bytes, "text/plain", "cloud")).toThrow("bad audio");
  });
});
