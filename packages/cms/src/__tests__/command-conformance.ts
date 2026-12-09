import { expect } from 'vitest';
import { Validator, type Schema } from '@cfworker/json-schema';
import { createToolRegistry, type ToolRegistration } from '@jini-ai/core';
import { prepareToolRegistry } from '@jini-ai/core/composition';
import { createCommandValidation } from '@jini-ai/core/tool-command-validation';

export const { compileCommandValidator, inspectCommand } = createCommandValidation(schema => new Validator(schema as Schema, '2020-12', false));

/** Exercise the domain's real registrations without executing writes or injecting example inputs. */
export function expectCommandConformance(registrations: readonly ToolRegistration[]): void {
  expect(registrations.length).toBeGreaterThan(0);
  const registry = createToolRegistry({});
  prepareToolRegistry({ registry, inspect: inspectCommand });
  for (const registration of registrations) registry.register(registration);
  const problems: unknown[] = [];
  for (const descriptor of registry.list({})) {
    try {
      if (descriptor.inputSchema === undefined || descriptor.inputExample === undefined) {
        problems.push({ id: descriptor.id, error: descriptor.unavailableReason ?? 'missing registered schema or example' });
        continue;
      }
      const command = compileCommandValidator(descriptor, { generateExample: false });
      const { inputExample } = command.descriptor;
      const wireValue: unknown = JSON.parse(JSON.stringify(inputExample));
      const issues = command.validate(wireValue);
      if (issues.length !== 0) problems.push({ id: descriptor.id, issues });
    } catch (error) {
      problems.push({ id: descriptor.id, error: error instanceof Error ? error.message : String(error) });
    }
  }
  expect(problems).toEqual([]);
}
