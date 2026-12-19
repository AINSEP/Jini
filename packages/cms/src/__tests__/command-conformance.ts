import { expect } from 'vitest';
import { Validator, type Schema } from '@cfworker/json-schema';
import type { ToolRegistration } from '@jini-ai/core';
import { createCommandValidation } from '@jini-ai/core/tool-command-validation';

export const { compileCommandValidator, inspectCommand } = createCommandValidation(schema => new Validator(schema as Schema, '2020-12', false));

/** Exercise the domain's real registrations without executing writes or injecting example inputs. */
export function expectCommandConformance(registrations: readonly ToolRegistration[]): void {
  expect(registrations.length).toBeGreaterThan(0);
  const problems: unknown[] = [];
  // Preparation can populate inputExample; only the original descriptor tells us what the CMS authored.
  for (const { descriptor } of registrations) {
    if (descriptor.inputSchema === undefined) {
      problems.push({ id: descriptor.id, error: 'missing registered input schema' });
      continue;
    }
    const inspection = inspectCommand(descriptor, { generateExample: false });
    if ('reason' in inspection) {
      problems.push({ id: descriptor.id, error: inspection.reason });
      continue;
    }
    if (inspection.descriptor.inputExample === undefined) {
      problems.push({ id: descriptor.id, error: 'needs a valid input example for CMS conformance' });
      continue;
    }
    const wireValue: unknown = JSON.parse(JSON.stringify(inspection.descriptor.inputExample));
    const issues = inspection.command.validate(wireValue);
    if (issues.length !== 0) problems.push({ id: descriptor.id, issues });
  }
  expect(problems, JSON.stringify(problems)).toEqual([]);
}
