import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import { test, vi } from "vitest";
import { startPluginActivationPolling } from "../../activation-polling.js";

test("BUG J-B01: handles a readiness rejection before the first poll", async () => {
  const bootError = new Error("boot failed");
  const unhandled: unknown[] = [];
  const emit = process.emit;
  // Catch only this test's real Node notification so it cannot fail the runner out of band.
  const processEmit = vi.spyOn(process, "emit").mockImplementation(function (this: NodeJS.Process, event: string | symbol, ...args: unknown[]) {
    if (event === "unhandledRejection" && args[0] === bootError) {
      unhandled.push(args[0]);
      return true;
    }
    return Reflect.apply(emit, this, [event, ...args]);
  });
  let polling: ReturnType<typeof startPluginActivationPolling> | undefined;
  try {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    polling = startPluginActivationPolling({
      workspaceId: "w",
      pluginRuntimeReady: Promise.reject(bootError),
      pluginActivationRepo: { listAll: async () => { throw new Error("unexpected activation read"); } },
      onPluginEnabled: async () => { throw new Error("unexpected enable"); },
      onPluginDisabled: () => { throw new Error("unexpected disable"); },
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    });
    await setImmediate(); // Let Node check the promise before any interval callback can run.
    assert.deepEqual(unhandled, []);
  } finally {
    polling?.stop();
    vi.useRealTimers();
    processEmit.mockRestore();
  }
});
