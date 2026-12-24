import { expect, test } from 'vitest';
import { PdfSigningLibraryIdError } from '../src/pdf/signing/async-access.js';
import { createPdfSigningPort } from '../src/pdf/signing/port.js';
import type { PdfRef } from '../src/pdf/workspace.js';
import { memorySigningHost, sourceId as id } from './fixtures/memory-signing-host.js';

const field = { kind: 'signature', page: 1, x: 0.15, y: 0.45, width: 0.22, height: 0.055, required: true, signer: 'Sam Rivera' } as const;
const appearance = { kind: 'type', name: 'Sam Rivera', initials: 'SR', font: 'Allura' } as const;
const alex = { workspaceId: 'north', personId: 'alex' };
const blair = { workspaceId: 'north', personId: 'blair' };
const stale = '[INPUT] The signing draft changed. Reload it and try again.';
const allow = () => {};
const sign = { id, revision: 1, batch: { marks: {} } };

async function prepared() {
  const host = await memorySigningHost();
  const first = host.signer(alex);
  await first.update({ id, revision: 0, change: { action: 'add', fields: [field] } });
  await first.adopt({ appearance });
  return { host, first };
}

test('one person never sees or applies another person\'s saved signature', async () => {
  const { host, first } = await prepared();
  const second = host.signer(blair);
  expect((await second.state({ id })).saved).toBeNull();
  await expect(second.planBatch({ id, revision: 1, batch: { marks: { fieldId: (await second.state({ id })).draft.fields[0]!.id } } }))
    .rejects.toThrow('Save a signature before applying it to a field.');
  await second.adopt({ appearance: { ...appearance, font: 'Sacramento' } });
  expect((await first.state({ id })).saved).toEqual(appearance);
});

test('workspaces share neither drafts nor saved signatures', async () => {
  const { host } = await prepared();
  const elsewhere = host.signer({ workspaceId: 'south', personId: alex.personId });
  expect(await elsewhere.state({ id })).toEqual({ draft: { revision: 0, fields: [], appearances: {} }, saved: null });
});

test('a stale revision is refused with the same message', async () => {
  const { first } = await prepared();
  await expect(first.update({ id, revision: 0, change: { action: 'signer', signer: 'Sam Rivera' } })).rejects.toThrow(stale);
  await expect(first.finishBatch({ ...sign, revision: 0 }, 'user', allow)).rejects.toThrow(stale);
});

test('a failed publish leaves the draft alone and can be retried', async () => {
  const { host, first } = await prepared();
  host.hooks.beforeCommit = async () => { throw new Error('Blob storage is down.'); };
  await expect(first.finishBatch(sign, 'user', allow)).rejects.toThrow('Blob storage is down.');
  expect((await first.state({ id })).draft).toMatchObject({ revision: 1 });
  expect(host.audits).toHaveLength(0);
  host.hooks.beforeCommit = async () => {};
  await expect(first.finishBatch(sign, 'user', allow)).resolves.toMatchObject({ revision: 2, signedCopy: { signed: true } });
  expect(host.publications[1]!.operationId).toBe(host.publications[0]!.operationId);
  expect(host.copies('north')).toBe(1);
});

test('a retry after a lost reply returns the one copy, after the access check', async () => {
  const { host, first } = await prepared();
  host.hooks.afterCommit = () => { throw new Error('The connection dropped.'); };
  await expect(first.finishBatch(sign, 'user', allow)).rejects.toThrow('The connection dropped.');
  const retry = await first.finishBatch(sign, 'user', allow);
  expect(retry.signedCopy).toBeDefined();
  expect(host.copies('north')).toBe(1);
  expect(host.audits).toHaveLength(1);
  expect(host.publications).toHaveLength(1);
  await expect(first.finishBatch(sign, 'user', () => { throw new Error('No access.'); })).rejects.toThrow('No access.');
});

test('two people making the same request make one copy, and the second is told the draft changed', async () => {
  const { host, first } = await prepared();
  const second = host.signer(blair);
  await second.adopt({ appearance });
  await first.finishBatch(sign, 'user', allow);
  await expect(second.finishBatch(sign, 'user', allow)).rejects.toThrow(stale);
  expect(host.copies('north')).toBe(1);
  expect(host.audits).toHaveLength(1);
});

test('two concurrent retries that both reach publish get the same copy', async () => {
  const { host, first } = await prepared();
  let arrived = () => {};
  const both = new Promise<void>((resolve) => { let count = 0; arrived = () => { if (++count === 2) resolve(); }; });
  host.hooks.beforeCommit = () => { arrived(); return both; };
  const [one, two] = await Promise.all([first.finishBatch(sign, 'user', allow), first.finishBatch(sign, 'user', allow)]);
  expect(two.signedCopy!.id).toBe(one.signedCopy!.id);
  expect(host.publications).toHaveLength(2);
  expect(host.audits).toHaveLength(1);
});

test('finish refuses a newer draft that no longer refers to the published copy', async () => {
  const { host, first } = await prepared();
  const publish = host.store.publish;
  host.store.publish = async (input) => {
    const result = await publish(input);
    const saved = input.signedDraft(result.id);
    expect(await host.store.writeDraft({
      workspaceId: input.workspaceId, id, expectedRevision: saved.revision,
      draft: { revision: saved.revision + 1, fields: [], appearances: {} },
    })).toBe(true);
    return result;
  };

  await expect(first.finishBatch(sign, 'user', allow)).rejects.toThrow(stale);
  expect(host.copies('north')).toBe(1);
  expect((await first.state({ id })).draft.revision).toBe(3);
});

test('a Library id that is not a UUID v4 is refused by name', async () => {
  const { host, first } = await prepared();
  host.hooks.newId = () => 'file-42';
  const result = first.finishBatch(sign, 'user', allow);
  await expect(result).rejects.toBeInstanceOf(PdfSigningLibraryIdError);
  await expect(result).rejects.toThrow('"file-42". Library ids must be UUID v4');
});

test('the signing port works over the asynchronous service', async () => {
  const { first } = await prepared();
  const port = createPdfSigningPort(first);
  const ref = id as PdfRef;
  await expect(port.applyBatch({ ref, revision: 1, marks: {} })).resolves.toMatchObject({ revision: 2 });
  await expect(port.finishSigning({ ref, revision: 2 })).resolves.toMatchObject({ revision: 3, signedCopy: { signed: true } });
});
