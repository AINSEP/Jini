import { expect, it } from "vitest";
import { captureEvalRun, runEvalCases, summarizeEvalCases } from "../index.js";

it("captures admission and events, then stops after text", async () => {
  let stopped = false;
  const result = await captureEvalRun({
    text: "prompt", signal: new AbortController().signal,
    driver: { start: async () => ({
      request: { model: "fake" },
      events: (async function* () {
        yield "text";
        yield stopped ? "cancelled" : "completed";
      })(),
      stop: async () => { stopped = true; },
    }) },
  }, { stopAfter: event => event === "text" });
  expect(result).toEqual({ request: { model: "fake" }, events: ["text", "cancelled"], stopped: true });
});

it("waits for cancelled work to tear down before resetting the shared profile", async () => {
  const profile = { busy: false };
  const results = await runEvalCases({
    shared: {
      profile,
      assertClean: async () => expect(profile.busy).toBe(false),
      reset: async () => expect(profile.busy).toBe(false),
    },
    cases: [{
      id: "slow",
      run: async ({ profile, signal }) => {
        profile.busy = true;
        await new Promise<void>(resolve => signal.addEventListener("abort", () => resolve(), { once: true }));
        await Promise.resolve();
        profile.busy = false;
      },
    }, {
      id: "next",
      run: async input => expect(input.profile).toBe(profile),
    }],
  }, { timeoutMs: 20 });
  expect(results.map(result => result.status)).toEqual(["timed-out", "passed"]);
  expect(summarizeEvalCases({ results, title: "Cases" })).toMatchObject({ ok: false, markdown: expect.stringContaining("1/2 passed") });
});
