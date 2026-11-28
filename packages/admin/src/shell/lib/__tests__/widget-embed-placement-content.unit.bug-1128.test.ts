import { expect, it, vi } from "vitest";
import { uniqueId } from "../unique-id.js";

it("BUG J-B26: distinguishes different random word pairs in the same millisecond", () => {
  const pairs = [[1, 74], [38, 2]]; // Base 36: 1 + 22 vs. 12 + 2.
  const clock = vi.spyOn(Date, "now").mockReturnValue(123);
  vi.stubGlobal("crypto", {
    getRandomValues: (words: Uint32Array) => { words.set(pairs.shift()!); return words; },
  });
  try {
    const ids = [uniqueId(), uniqueId()];
    expect(pairs).toEqual([]);
    expect(new Set(ids).size).toBe(2);
  } finally {
    clock.mockRestore();
    vi.unstubAllGlobals();
  }
});
