import { expect, it } from "vitest";
import { engineLiveness } from "../process.js";

it("reports startup, stalls, renewed activity and confirmed exit", () => {
  const sample = { startedAt: 10, now: 12, silenceMs: 5, exited: false };
  expect(engineLiveness({ ...sample, lastEventAt: 8 })).toBe("starting");
  expect(engineLiveness({ ...sample, now: 15 })).toBe("silent");
  expect(engineLiveness({ ...sample, lastEventAt: 10 })).toBe("alive");
  const quiet = { ...sample, lastEventAt: 12, now: 17 };
  expect(engineLiveness(quiet)).toBe("silent");
  const busy = { ...quiet, lastProgressAt: 16 };
  expect(engineLiveness(busy)).toBe("alive");
  expect(engineLiveness({ ...busy, exited: true })).toBe("gone");
});
