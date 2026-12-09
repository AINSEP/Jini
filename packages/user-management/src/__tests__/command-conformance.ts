import { Validator, type Schema } from "@cfworker/json-schema";
import type { ToolRegistration } from "@jini-ai/core";
import { createCommandValidation } from "@jini-ai/core/tool-command-validation";
import { expect } from "vitest";

const { inspectCommand } = createCommandValidation(schema => new Validator(schema as Schema, "2020-12", false));

/** Prepare the actual published descriptors using the gateway's validator, without dispatching a command. */
export function expectDiscoverableCommands(registrations: readonly ToolRegistration[]): void {
  expect(registrations.length).toBeGreaterThan(0);
  const problems = registrations.flatMap(({ descriptor }) => {
    const command = inspectCommand(descriptor);
    if ("reason" in command) return [command.reason];
    const issues = command.command.validate(command.descriptor.inputExample);
    return issues.length === 0 ? [] : [`${descriptor.id} has an invalid input example`];
  });
  expect(problems).toEqual([]);
}
