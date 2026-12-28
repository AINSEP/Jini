import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { watchEngineLiveness } from "../process.js";

const root = { pid: 10, ppid: 1, cpuSeconds: 1 };
const child = { pid: 11, ppid: 10, cpuSeconds: 2 };
const grandchild = { pid: 12, ppid: 11, cpuSeconds: 3 };
const unrelated = { pid: 20, ppid: 1, cpuSeconds: 9 };

describe("watchEngineLiveness", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("reports descendant CPU growth after a baseline and ignores unrelated CPU", async () => {
    const sample = vi.fn()
      .mockResolvedValueOnce([grandchild, root, child, unrelated])
      .mockResolvedValueOnce([root, child, grandchild, { ...unrelated, cpuSeconds: 30 }])
      .mockResolvedValueOnce([{ ...grandchild, cpuSeconds: 3.5 }, root, child, unrelated]);
    const onProgress = vi.fn();
    const stop = watchEngineLiveness({ pid: root.pid, onProgress }, { sample });
    await vi.advanceTimersByTimeAsync(40_000);
    expect(onProgress).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(onProgress).toHaveBeenCalledTimes(1);
    stop();
  });

  it("continues sampling after a rejected or empty probe", async () => {
    const sample = vi.fn()
      .mockResolvedValueOnce([root])
      .mockRejectedValueOnce(new Error("probe failed"))
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([root]);
    const onProgress = vi.fn();
    const stop = watchEngineLiveness({ pid: root.pid, onProgress }, { sample });
    await vi.advanceTimersByTimeAsync(80_000);
    expect(sample).toHaveBeenCalledTimes(4);
    expect(onProgress).not.toHaveBeenCalled();
    stop();
  });

  it("skips overlapping samples and ignores a late result after stopping", async () => {
    let finish!: (rows: readonly typeof root[]) => void;
    const pending = new Promise<readonly typeof root[]>(resolve => { finish = resolve; });
    const sample = vi.fn().mockResolvedValueOnce([root]).mockReturnValue(pending);
    const onProgress = vi.fn();
    const stop = watchEngineLiveness({ pid: root.pid, onProgress }, { sample, intervalMs: 10 });
    await vi.advanceTimersByTimeAsync(30);
    expect(sample).toHaveBeenCalledTimes(2);
    stop();
    stop();
    finish([{ ...root, cpuSeconds: 5 }]);
    await vi.advanceTimersByTimeAsync(30);
    expect(sample).toHaveBeenCalledTimes(2);
    expect(onProgress).not.toHaveBeenCalled();
  });

  it("does not schedule a probe when there is no local PID", async () => {
    const sample = vi.fn();
    const stop = watchEngineLiveness({ pid: undefined, onProgress: vi.fn() }, { sample });
    await vi.advanceTimersByTimeAsync(20_000);
    expect(sample).not.toHaveBeenCalled();
    stop();
  });
});
