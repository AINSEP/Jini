import { expect, it } from 'vitest';
import { currentIncidents, withIncidentScope } from '../request-incidents.js';

it('keeps concurrent and nested receipts separate for a reused error', async () => {
  const error = new Error('same failure');
  const record = (id: string) => withIncidentScope(async () => {
    currentIncidents()!.set(error, id);
    await Promise.resolve();
    withIncidentScope(() => expect(currentIncidents()?.has(error)).toBe(false));
    return currentIncidents()?.get(error);
  });
  expect(await Promise.all([record('first'), record('second')])).toEqual(['first', 'second']);
  expect(currentIncidents()).toBeUndefined();
});
