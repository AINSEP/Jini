import { expect } from 'vitest';
import { createToolRegistry, type ToolRegistration } from '@jini-ai/core';
import { createToolExecutor } from '@jini-ai/daemon';

/** Exercise the actual registry publication path without dispatching any commands. */
export function expectAuthoredCommands(registrations: readonly ToolRegistration[]) {
  const registry = createToolRegistry({});
  createToolExecutor({ registry });
  for (const registration of registrations) registry.register(registration);
  const published = registry.list({});
  expect(published.map(({ id }) => id)).toEqual(registrations.map(({ descriptor }) => descriptor.id));
  const authored = new Map(registrations.map(({ descriptor }) => [descriptor.id, descriptor.inputExample]));
  const defects = published.flatMap(({ id, inputExample, unavailableReason }) => {
    if (unavailableReason !== undefined) return [{ id, reason: unavailableReason }];
    const example = authored.get(id);
    if (example === undefined) return [{ id, reason: 'No authored input example' }];
    expect(inputExample, id).toEqual(example);
    return [];
  });
  expect(defects).toEqual([]);
}
