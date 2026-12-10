import type { ToolRegistration } from "@jini-ai/core";
import { expect } from "vitest";
import { expectAuthoredExamples as expectExamples } from "../../../../scripts/testing/authored-examples.mjs";

/** Use the real published contracts without dispatching a payment or changing the catalog. */
export function expectAuthoredExamples(registrations: readonly ToolRegistration[]): void {
  expect(registrations.length).toBeGreaterThan(0);
  const descriptors = registrations.map(({ descriptor }) => descriptor);
  expectExamples(descriptors, descriptors.map(({ id }) => id));
}
