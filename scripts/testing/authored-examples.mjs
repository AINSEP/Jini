import { Validator } from '@cfworker/json-schema';
import { createCommandValidation } from '@jini-ai/core/tool-command-validation';
import { expect } from 'vitest';

const { inspectCommand } = createCommandValidation(schema => new Validator(schema, '2020-12', false));

/** Assert that the named commands publish real examples accepted by the command surface. */
export function expectAuthoredExamples(descriptors, ids) {
  const byId = new Map(descriptors.map(descriptor => [descriptor.id ?? descriptor.name, descriptor]));
  for (const id of ids) {
    const descriptor = byId.get(id);
    expect(descriptor?.inputExample, `${id} must publish an authored example`).toBeDefined();
    expect(descriptor?.inputSchema, `${id} must publish its input schema`).toBeDefined();
    const checked = inspectCommand({ ...descriptor, id }, { generateExample: false });
    if ('reason' in checked) throw new Error(checked.reason);
    const example = descriptor.inputExample;
    const roundTripped = JSON.parse(JSON.stringify(example));
    expect(roundTripped, `${id} must preserve its authored example through JSON`).toStrictEqual(example);
    expect(checked.command.validate(roundTripped), id).toEqual([]);
  }
}
