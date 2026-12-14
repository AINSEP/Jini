import { describe, expect, it } from 'vitest';
import { createSyntheticSyncFixture } from '../testing/index.js';
import { InjectedFault } from '../testing/faults.js';
import { note } from './support.js';

async function failure(operation: Promise<unknown>): Promise<Error> {
  try {
    await operation;
  } catch (error) {
    return error as Error;
  }
  throw new Error('expected the operation to fail');
}

/** The fixture's current grant, re-derived so a test never hard-codes an epoch. */
function currentGrant(fixture: ReturnType<typeof createSyntheticSyncFixture>) {
  const epoch = fixture.grantAuthority.currentEpoch({ scope: fixture.scope });
  if (epoch === null) throw new Error('fixture is signed out');
  return { scope: fixture.scope, epoch };
}

describe('server push rollback', () => {
  for (const point of ['server.push.mutation', 'server.push.receipt', 'server.push.change'] as const) {
    it(`leaves the authoritative replica unchanged when the ${point} checkpoint faults`, async () => {
      const fixture = createSyntheticSyncFixture();
      await fixture.signIn();
      await fixture.client.write({ id: 'note-1', value: note({ title: 'first' }) });

      fixture.faults.failOnce(point);
      const error = await failure(fixture.client.push());
      expect(error).toBeInstanceOf(InjectedFault);

      // Nothing from the batch is visible on the server: no record, no change, no advance.
      expect(await fixture.server.snapshot({ grant: currentGrant(fixture) })).toMatchObject({ records: [] });

      // The same mutation still applies cleanly afterwards, proving no receipt was left behind.
      fixture.faults.clear();
      const pushed = await fixture.client.push();
      expect(pushed.results.map(result => result.status)).toEqual(['applied']);
      expect(pushed.discarded).toBe(false);
    });
  }
});
