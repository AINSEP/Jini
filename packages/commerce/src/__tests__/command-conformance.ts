import { Validator, type Schema } from "@cfworker/json-schema";
import type { ToolRegistration } from "@jini-ai/core";
import { createCommandValidation } from "@jini-ai/core/tool-command-validation";
import { expect } from "vitest";

const { inspectCommand } = createCommandValidation(schema => new Validator(schema as Schema, "2020-12", false));

/** Use the real published contracts without dispatching a payment or changing the catalog. */
export function expectAuthoredExamples(registrations: readonly ToolRegistration[]): void {
  expect(registrations.length).toBeGreaterThan(0);
  const problems = registrations.flatMap(({ descriptor }) => {
    const checked = inspectCommand(descriptor, { generateExample: false });
    if ("reason" in checked) return [{ id: descriptor.id, reason: checked.reason }];
    const example = JSON.parse(JSON.stringify(checked.descriptor.inputExample)) as unknown;
    const issues = checked.command.validate(example);
    return issues.length > 0 ? [{ id: descriptor.id, reason: JSON.stringify(issues) }] : [];
  });
  expect(problems).toEqual([]);
}
