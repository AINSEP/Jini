import { expect, test } from "vitest";
import { createExperiment } from "../experiment.js";

test("assignment is stable, counts unique exposed visitors and checks consent on every event", async () => {
  let permitted = true;
  const options = { id: "layout", guardrails: ["error"], consent: {
    visitorAnalyticsProof: async () => ({ receiptId: "receipt", policyVersion: "v1" }),
    visitorAnalyticsDeliveryAllowed: async () => permitted,
  } };
  const exp = createExperiment(options);
  const input = { visitorKey: "test", request: {} };
  const arm = await exp.assign(input);
  expect(await createExperiment(options).assign(input)).toBe(arm);
  await exp.record({ ...input, outcome: "goal" });
  for (const outcome of ["exposure", "exposure"] as const) await exp.record({ ...input, outcome });
  expect((await exp.results()).find(row => row.arm === arm)?.goal.count).toBe(0);
  await exp.record({ ...input, outcome: "guardrail", metric: "error" });
  await exp.record({ ...input, outcome: "goal" });
  permitted = false;
  expect(await exp.assign(input)).toBeUndefined();
  expect(await exp.record({ ...input, outcome: "goal" })).toBe(false);
  const rows = await exp.results();
  expect(rows.find(row => row.arm === arm)).toMatchObject({ sampleSize: 1, goal: { rate: 1 }, guardrails: { error: { count: 1 } } });
  expect(rows.find(row => row.arm !== arm)?.goal.rate).toBeNull();
});
