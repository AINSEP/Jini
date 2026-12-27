import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryUnitOfWork } from '@jini-ai/office/testing';
import { bindPermanentRowDelete } from '../tools/permanent-row-delete.mjs';

const ref = 'row-1';
const title = 'Planning notes';
const input = { ref, expectedRevision: 1 };
const approved = { confirmed: true, respondedBy: 'human' };

async function fixture() {
  const store = createMemoryUnitOfWork().store('document');
  const signal = new AbortController().signal;
  await store.transact(async tx => {
    await tx.create(ref, { title });
    await tx.appendHistory(ref, { revision: 1, snapshot: { title } });
  });
  return {
    store,
    invoke(requestApproval, authorize = async () => {}, expectedRevision = input.expectedRevision) {
      const run = bindPermanentRowDelete({ store, toolId: 'row_delete', requestApproval, authorize, labelRow: row => row.title });
      return run({ input: { ref, expectedRevision }, context: { signal } });
    },
    history: () => store.transact(tx => tx.readHistory(ref)),
  };
}

test('uses a human card for the exact saved revision and removes both row and history after approval', async () => {
  const f = await fixture();
  const steps = [];
  const result = await f.invoke(async ({ spec }) => {
    steps.push('card');
    assert.deepEqual(spec.details, [
      { label: 'Row', value: title },
      { label: 'Reference', value: ref },
      { label: 'Revision', value: 1 },
    ]);
    assert.equal(spec.danger, true);
    assert.equal(spec.humanOnly, true);
    assert.equal((await f.store.read(ref)).revision, 1);
    assert.equal((await f.history()).length, 1);
    return approved;
  }, async () => { steps.push('authorize'); });

  assert.deepEqual(steps, ['authorize', 'card', 'authorize']);
  assert.deepEqual(result, { removed: true });
  assert.equal(await f.store.read(ref), undefined);
  assert.deepEqual(await f.history(), []);
});

for (const answer of [{ confirmed: false }, { confirmed: true }, { confirmed: true, respondedBy: 'agent' }]) {
  test(`retains the row and history after ${JSON.stringify(answer)}`, async () => {
    const f = await fixture();
    assert.deepEqual(await f.invoke(async () => answer), { removed: false });
    assert.equal((await f.store.read(ref)).revision, 1);
    assert.deepEqual(await f.history(), [{ revision: 1, snapshot: { title } }]);
  });
}

test('rejects a missing approval port and refuses a stale request before presenting a card', async () => {
  const f = await fixture();
  await assert.rejects(f.invoke(undefined), { code: 'missing-capability' });
  await assert.rejects(f.invoke(async () => assert.fail('a stale request cannot show a card'), undefined, 2),
    { code: 'stale-revision' });
  assert.equal((await f.store.read(ref)).revision, 1);
});

test('retains a newer row and its history when a revision changes while the card is open', async () => {
  const f = await fixture();
  await assert.rejects(f.invoke(async () => {
    await f.store.transact(tx => tx.compareAndSwap(ref, 1, { title: 'Updated notes' }));
    return approved;
  }), { code: 'stale-revision' });
  assert.equal((await f.store.read(ref)).revision, 2);
  assert.deepEqual(await f.history(), [{ revision: 1, snapshot: { title } }]);
});

test('refuses a delete if the host revokes permission during approval', async () => {
  const f = await fixture();
  let authorized = true;
  await assert.rejects(f.invoke(async () => {
    authorized = false;
    return approved;
  }, async () => {
    if (!authorized) throw Object.assign(new Error('Access revoked.'), { code: 'forbidden' });
  }), { code: 'forbidden' });
  assert.equal((await f.store.read(ref)).revision, 1);
  assert.equal((await f.history()).length, 1);
});
