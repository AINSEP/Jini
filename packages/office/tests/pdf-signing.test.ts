import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { PDFDocument, rgb } from 'pdf-lib';
import { createToolRegistry } from '@jini-ai/core';
import { expect, test, vi } from 'vitest';
import { createNodePdf } from '../src/pdf/adapters/node.js';
import type { PdfPageReader } from '../src/pdf/core/pdf-page-reader.js';
import type { DocumentLibrary, LibraryItem } from '../src/pdf/core/library-ports.js';
import { createPdfLibrary } from '../src/pdf/core/pdf-library.js';
import { checkAppearance, planSigningBatch, updatedDraft } from '../src/pdf/signing/signing-fields.js';
import { createPdfSigning } from '../src/pdf/signing/signing.js';
import { signingStore } from '../src/pdf/signing/signing-store.js';
import { runPdfCommand, type CommandCaller, type PdfCommandDefinition } from '../src/pdf/tools/command.js';
import { bindPdfToolCommands } from '../src/pdf/tools/registration.js';
import { registerPdfAgentCommands } from '../src/pdf/tools/tools.js';
import { registerPdfCommands } from '../src/pdf/tools/viewer-tools.js';

const id = '00000000-0000-4000-8000-000000000001';
const hash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

async function fixture(ports: {
  maxFindTextChars?: number;
  maxFields?: number;
  signaturePromptTimeoutMs?: number;
  pdfBytes?: Uint8Array;
  pageReader?: PdfPageReader;
} = {}) {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE library_items (id TEXT PRIMARY KEY)');
  db.prepare('INSERT INTO library_items VALUES (?)').run(id);
  const bytes = ports.pdfBytes ?? await readFile(new URL('../fixtures/pdf/simple.pdf', import.meta.url));
  const items = new Map<string, LibraryItem>([[id, {
    id, created: '2026-12-20', name: 'Original.pdf', mime: 'application/pdf', size: bytes.length,
    sha256: hash(bytes), source: 'import', shared: true,
  }]]);
  const blobs = new Map([[hash(bytes), bytes as Uint8Array]]);
  const beforePublish = vi.fn();
  const host: DocumentLibrary = {
    get: ({ id }) => items.get(id),
    list: () => ({ items: [...items.values()], more: false }),
    read: async ({ sha256 }) => blobs.get(sha256)!,
    async save(input, onInsert) {
      beforePublish();
      const item = { ...items.get(id)!, id: input.id!, name: input.name, size: input.bytes.length,
        sha256: hash(input.bytes), source: input.source, shared: false };
      db.exec('BEGIN');
      try {
        db.prepare('INSERT INTO library_items VALUES (?)').run(item.id);
        onInsert?.(item);
        db.exec('COMMIT');
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
      items.set(item.id, item);
      blobs.set(item.sha256, input.bytes);
      return item;
    },
    saveBatch: async () => [],
    rename: async () => items.get(id)!,
    share: async () => {},
  };
  const library = createPdfLibrary({ library: host });
  const store = signingStore(db);
  const api = createNodePdf();
  const signing = createPdfSigning({ store, library, api, changed: () => {}, maxFields: ports.maxFields });
  const kernel = createToolRegistry({});
  const adapter = bindPdfToolCommands({ register: kernel.register, policy: { authorize: () => 'allow' } });
  const definitions = new Map<string, PdfCommandDefinition>();
  const registry: typeof adapter = {
    register(definition) {
      definitions.set(definition.id, definition);
      adapter.register(definition);
    },
  };
  registerPdfCommands({
    registry, api, library, signing, ...(ports.pageReader && { pageReader: ports.pageReader }), canAccess: () => true, changed() {},
    importPdfs: async () => [], exportPdf: async () => false, loadAsset: async () => new Uint8Array(),
    readPdf: async () => ({ bytes, name: 'Original.pdf' }), invokeAsUser: async () => {}, maxFindTextChars: ports.maxFindTextChars, signaturePromptTimeoutMs: ports.signaturePromptTimeoutMs,
  });
  registerPdfAgentCommands({ registry, api, library, allowed: () => true });
  const review = vi.fn<NonNullable<Parameters<typeof runPdfCommand>[3]>>(async () => true);
  const run = (tool: string, input: unknown, caller: CommandCaller = { actor: 'agent' }) => runPdfCommand(definitions.get(tool)!, input, caller, review);
  return { db, bytes, signing, library, beforePublish, review, run, kernel };
}

const position = { page: 1, x: 0.15, y: 0.45, width: 0.22, height: 0.055, required: true, signer: 'Sam Rivera' } as const;

test('draft filling runs without a card and stale signing requests fail before review', async () => {
  const { db, signing, review, run, kernel } = await fixture();
  try {
    expect(kernel.list({}).find(tool => tool.id === 'pdf.fill_fields')?.inputSchema).toMatchObject({
      type: 'object', required: ['id', 'revision'], additionalProperties: false,
    });
    const draft = await signing.update({ id, revision: 0, change: { action: 'add', fields: [{ ...position, kind: 'text' }] } });
    const result = await run('pdf.fill_fields', { id, revision: 1, values: [{ fieldId: draft.fields[0]!.id, value: 'Sam Rivera' }] });
    expect(result.output).toMatchObject({ revision: 2, fields: [{ completed: true }] });
    await expect(run('pdf.apply_saved_signature', { id, revision: 1 })).rejects.toMatchObject({
      code: 'INPUT', message: '[INPUT] The signing draft changed. Reload it and try again.',
    });
    expect(review).not.toHaveBeenCalled();
    await result.inverse?.();
    const restored = signing.state({ id }).draft;
    expect(restored.revision).toBe(3);
    expect(restored.fields[0]!.value).toBeUndefined();
  } finally { db.close(); }
});

test('the finish card lists each filled field with its page and value', async () => {
  const { db, signing, run, review } = await fixture();
  try {
    const added = await signing.update({ id, revision: 0, change: { action: 'add', fields: [
      { ...position, kind: 'text', label: 'Tenant' }, { ...position, y: 0.6, kind: 'signature' },
    ] } });
    signing.adopt({ appearance: { kind: 'type', name: 'Sam Rivera', initials: 'SR', font: 'Allura' } });
    await run('pdf.fill_fields', { id, revision: 1, values: [{ fieldId: added.fields[0]!.id, value: 'Sam Rivera' }] });
    // An agent cannot reach the finish card until a signature or initials is on the draft.
    await run('pdf.apply_saved_signature', { id, revision: 2 });
    review.mockResolvedValueOnce(false);
    await expect(run('pdf.finish_signing', { id, revision: 3 })).rejects.toMatchObject({ code: 'APPROVAL_DECLINED' });
    expect(review).toHaveBeenCalledWith(expect.objectContaining({ rows: [
      { label: 'Tenant · Page 1 (1)', value: 'Sam Rivera' },
      { label: 'Sign here · Page 1 (2)', value: 'Sam Rivera (Sign here)' },
    ] }));
  } finally { db.close(); }
});

test('signing reports explicit approval outcomes without applying the command', async () => {
  const { db, signing, run, review } = await fixture();
  try {
    await signing.update({ id, revision: 0, change: { action: 'add', fields: [{ ...position, kind: 'signature' }] } });
    signing.adopt({ appearance: { kind: 'type', name: 'Sam Rivera', initials: 'SR', font: 'Allura' } });
    review.mockResolvedValueOnce({ accepted: false, reason: 'expired' });
    await expect(run('pdf.fill_and_sign', { id, revision: 1 })).rejects.toMatchObject({
      code: 'APPROVAL_EXPIRED', status: 'expired', message: 'Command approval expired.',
    });
    review.mockResolvedValueOnce({ accepted: false, reason: 'declined' });
    await expect(run('pdf.fill_and_sign', { id, revision: 1 })).rejects.toMatchObject({
      code: 'APPROVAL_DECLINED', status: 'declined', message: 'Command approval was declined.',
    });
    expect(signing.state({ id }).draft.revision).toBe(1);
  } finally { db.close(); }
});

test('signing checks saved appearance after review and publishes a distinct copy and one audit entry', async () => {
  const { db, bytes, library, signing, review, run } = await fixture();
  try {
    await signing.update({ id, revision: 0, change: { action: 'add', fields: [{ ...position, kind: 'signature' }] } });
    const appearance = { kind: 'type', name: 'Sam Rivera', initials: 'SR', font: 'Allura' } as const;
    signing.adopt({ appearance });
    review.mockImplementationOnce(async () => {
      signing.adopt({ appearance: { ...appearance, font: 'Sacramento' } });
      return true;
    });
    await expect(run('pdf.apply_saved_signature', { id, revision: 1 })).rejects.toMatchObject({ code: 'CHANGED' });
    review.mockResolvedValueOnce(false);
    await expect(run('pdf.fill_and_sign', { id, revision: 1 })).rejects.toMatchObject({ code: 'APPROVAL_DECLINED', status: 'declined', message: 'Command approval was declined or expired.' });
    expect(signing.state({ id }).draft.revision).toBe(1);
    const signed = await run('pdf.fill_and_sign', { id, revision: 1 });
    const copy = signing.state({ id }).draft.signedCopy!;
    expect(signed.output).toMatchObject({ revision: 2, signedCopy: { id: copy.id, signed: true } });
    expect(copy.id).not.toBe(id);
    expect((await library.read({ id }))?.bytes).toEqual(bytes);
    expect((await library.read(copy))?.bytes).not.toEqual(bytes);
    expect(db.prepare('SELECT source_id, signed_id, source_sha256 FROM pdf_signing_audit').all())
      .toEqual([{ source_id: id, signed_id: copy.id, source_sha256: hash(bytes) }]);
    expect(review).toHaveBeenCalledTimes(3);
  } finally { db.close(); }
});


test('a signing revision change during publication rolls back the copy and audit', async () => {
  const { db, signing, library, beforePublish, run } = await fixture();
  try {
    await signing.update({ id, revision: 0, change: { action: 'add', fields: [{ ...position, kind: 'signature' }] } });
    signing.adopt({ appearance: { kind: 'type', name: 'Sam Rivera', initials: 'SR', font: 'Allura' } });
    beforePublish.mockImplementationOnce(() => {
      const store = signingStore(db);
      store.write(id, { ...store.read(id), revision: 2, signer: 'Sam Rivera' });
    });
    await expect(run('pdf.fill_and_sign', { id, revision: 1 })).rejects.toMatchObject({
      code: 'INPUT', message: '[INPUT] The signing draft changed. Reload it and try again.',
    });
    expect(signing.state({ id }).draft).toMatchObject({ revision: 2, signer: 'Sam Rivera' });
    expect(library.list().map(({ id }) => id)).toEqual([id]);
    expect(db.prepare('SELECT * FROM pdf_signing_audit').all()).toEqual([]);
    const retry = await run('pdf.fill_and_sign', { id, revision: 2 });
    expect(retry.output).toMatchObject({ revision: 3, signedCopy: { signed: true } });
    expect(db.prepare('SELECT * FROM pdf_signing_audit').all()).toHaveLength(1);
  } finally { db.close(); }
});

test('a batch dates only the owner\'s own Date signed boxes', () => {
  const empty = { revision: 1, signer: null, fields: [], appearances: {} };
  const saved = { kind: 'type', name: 'Sam Rivera', initials: 'SR', font: 'Allura' } as const;
  const at = '2026-12-22T12:00:00.000Z';
  const date = { ...position, kind: 'date' } as const;
  const { draft } = planSigningBatch(empty, saved, { placements: [date, { ...date, signer: 'Alex Tenant' }, { ...date, label: 'Date of birth' }] }, at);
  expect(draft.fields.map(({ value }) => Boolean(value))).toEqual([true, false, false]);
  expect(() => planSigningBatch(empty, saved, { placements: [{ ...date, signer: 'Alex Tenant', initialValue: '2026-12-22' }] }, at))
    .toThrow('Only the owner');
  const other = { ...empty, fields: [{ ...date, signer: 'Alex Tenant', id: 'field-1' }] };
  expect(() => planSigningBatch(other, saved, { values: [{ fieldId: 'field-1', value: '2026-12-22' }] }, at)).toThrow('Only the owner');
});

test('finishing dates the owner\'s Date signed boxes already on the page and no other date', () => {
  const saved = { kind: 'type', name: 'Sam Rivera', initials: 'SR', font: 'Allura' } as const;
  const date = { ...position, kind: 'date' } as const;
  const fields = [{ ...date, id: 'own' }, { ...date, id: 'other', signer: 'Alex Tenant' }, { ...date, id: 'birth', label: 'Date of birth' }];
  const onPage = { revision: 1, signer: null, fields, appearances: {} };
  const at = '2026-12-22T12:00:00.000Z';
  const { draft } = planSigningBatch(onPage, saved, { finish: true }, at);
  expect(draft.fields.map(({ value }) => Boolean(value))).toEqual([true, false, false]);
  expect(planSigningBatch(onPage, saved, {}, at).updates.size).toBe(0);
});

test('another signer\'s date that is not a signing date takes a given value', () => {
  const empty = { revision: 1, signer: null, fields: [], appearances: {} };
  const saved = { kind: 'type', name: 'Sam Rivera', initials: 'SR', font: 'Allura' } as const;
  const at = '2026-12-22T12:00:00.000Z';
  const theirs = { ...position, kind: 'date', signer: 'Alex Tenant' } as const;
  const birth = { ...theirs, label: 'Date of birth' };
  const placed = planSigningBatch(empty, saved, { placements: [{ ...birth, initialValue: '1990-05-04' }] }, at);
  expect(placed.draft.fields[0]?.value).toMatchObject({ kind: 'text' });
  const onPage = { ...empty, fields: [{ ...birth, id: 'birth' }, { ...theirs, id: 'unlabelled' }, { ...theirs, id: 'signing', label: 'Date of signing' }] };
  const { draft } = planSigningBatch(onPage, saved, { values: [{ fieldId: 'birth', value: '1990-05-04' }] }, at);
  expect(draft.fields[0]?.value).toMatchObject({ kind: 'text' });
  for (const fieldId of ['unlabelled', 'signing']) {
    expect(() => planSigningBatch(onPage, saved, { values: [{ fieldId, value: '2026-12-22' }] }, at)).toThrow('Only the owner');
  }
  const started = planSigningBatch(empty, saved, { placements: [{ ...theirs, label: 'Start date', initialValue: '2026-12-22' }] }, at);
  expect(started.draft.fields[0]?.value).toMatchObject({ kind: 'text' });
  for (const label of ['Signature date', 'Tenant signature date', 'Date signed by tenant']) {
    const named = { ...empty, fields: [{ ...theirs, id: 'named', label }] };
    expect(() => planSigningBatch(named, saved, { values: [{ fieldId: 'named', value: '2026-12-22' }] }, at)).toThrow('Only the owner');
    expect(() => planSigningBatch(empty, saved, { placements: [{ ...theirs, label, initialValue: '2026-12-22' }] }, at)).toThrow('Only the owner');
  }
  for (const names of [{ label: 'Date of birth', caption: 'Date signed' }, { label: 'Date of birth', caption: 'Signature date' }, { caption: '' }]) {
    expect(() => planSigningBatch(empty, saved, { placements: [{ ...theirs, ...names, initialValue: '2026-12-22' }] }, at)).toThrow('Only the owner');
  }
  const own = { ...empty, fields: [{ ...position, kind: 'date' as const, label: 'Tenant signature date', id: 'own' }] };
  expect(planSigningBatch(own, saved, { finish: true }, at).updates.size).toBe(0);
});

test('finishing dates one named signer without a saved signature and preserves explicitly supplied dates', () => {
  const at = '2026-12-22T12:00:00.000Z';
  const theirs = { ...position, kind: 'date', signer: 'Alex Tenant' } as const;
  const one = { revision: 1, signer: null, fields: [{ ...theirs, id: 'first' }, { ...theirs, id: 'second' }], appearances: {} };
  const values = [{ fieldId: 'first', value: '2026-12-20' }];
  const { draft } = planSigningBatch(one, null, { values, finish: true }, at, 'en-US');
  expect(draft.fields.map(({ value }) => value)).toEqual([
    { kind: 'text', text: '12/20/2026', at }, { kind: 'text', text: '12/22/2026', at },
  ]);
  expect(planSigningBatch(one, null, { values }, at).draft.fields.map(({ value }) => Boolean(value))).toEqual([true, false]);
  const two = { ...one, fields: [{ ...theirs, id: 'first' }, { ...theirs, id: 'other', signer: 'Sam Rivera' }] };
  expect(() => planSigningBatch(two, null, { values: [{ fieldId: 'first', value: '2026-12-22' }] }, at)).toThrow('Only the owner');
});

test('fill and sign dates an already applied signature even without a saved appearance', async () => {
  const { db, signing, run, review } = await fixture();
  try {
    const draft = await signing.update({ id, revision: 0, change: { action: 'add', fields: [
      { ...position, kind: 'signature' }, { ...position, kind: 'date', label: 'Date signed', y: 0.6 },
    ] } });
    await signing.update({ id, revision: 1, change: { action: 'apply', fieldId: draft.fields[0]!.id,
      appearance: { kind: 'type', name: 'Sam Rivera', initials: 'SR', font: 'Allura' } } });
    expect(signing.state({ id }).saved).toBeNull();
    const input = { id, revision: 2 };
    const chooseInChat = vi.fn(async () => ({ text: '12/20/2026' }));
    await expect(run('pdf.ask_field_value', { ...input, fieldId: draft.fields[1]!.id }, {
      actor: 'agent', signal: new AbortController().signal, chatScope: { chooseInChat },
    })).rejects.toMatchObject({ code: 'INPUT', message: expect.stringContaining('filled automatically') });
    expect(chooseInChat).not.toHaveBeenCalled();
    const result = await run('pdf.fill_and_sign', input);
    expect(result.output).toMatchObject({ revision: 3, fields: [{ completed: true }, { completed: true }], signedCopy: { signed: true } });
    expect(review).toHaveBeenCalledWith(expect.objectContaining({ rows: [
      { label: 'Sign here · Page 1 (1)', value: 'Sam Rivera (Sign here)' },
      { label: 'Date signed · Page 1 (2)', value: expect.stringMatching(/\d/) },
    ] }));
  } finally { db.close(); }
});

test('claiming a date by ID only authorizes that unassigned field in a finalizing batch', () => {
  const own = { ...position, kind: 'date', signer: '', id: 'own', label: 'Date signed', dateFormat: 'YYYY-MM-DD' } as const;
  const other = { ...own, id: 'other', signer: 'Alex Tenant' };
  const current = { revision: 1, signer: null, fields: [own, other], appearances: {} };
  const saved = { kind: 'type', name: 'Sam Rivera', initials: 'SR', font: 'Allura' } as const;
  const at = '2026-12-22T12:00:00.000Z';
  const values = [{ fieldId: own.id, value: '2026-12-22' }];
  expect(() => planSigningBatch(current, saved, { dateFieldId: own.id, values }, at)).toThrow('final approval card');
  const { draft } = planSigningBatch(current, saved, { finish: true, dateFieldId: own.id, values }, at);
  expect(draft.fields.map(({ value }) => value)).toEqual([{ kind: 'text', text: '2026-12-22', at }, undefined]);
});

test('the owner can finalize with one explicitly claimed signing date in a multi-signer draft', async () => {
  const { db, signing, run, review } = await fixture();
  try {
    const { fields: [mark, own, other] } = await signing.update({ id, revision: 0, change: { action: 'add', fields: [
      { ...position, kind: 'signature' },
      { ...position, kind: 'date', signer: '', label: 'Date signed', dateFormat: 'YYYY-MM-DD', y: 0.6 },
      { ...position, kind: 'date', signer: 'Alex Tenant', label: 'Date signed', required: false, y: 0.7 },
    ] } });
    signing.adopt({ appearance: { kind: 'type', name: 'Sam Rivera', initials: 'SR', font: 'Allura' } });
    const value = '2026-12-22';
    const input = { id, revision: 1, fieldId: mark!.id, values: [{ fieldId: own!.id, value }] };
    review.mockResolvedValueOnce(false);
    await expect(run('pdf.fill_and_sign', input)).rejects.toMatchObject({ code: 'APPROVAL_DECLINED' });
    await expect(run('pdf.fill_and_sign', { ...input, dateFieldId: other!.id, values: [{ fieldId: other!.id, value }] }))
      .rejects.toMatchObject({ code: 'INPUT', message: expect.stringContaining('unassigned signing date') });
    await expect(run('pdf.fill_and_sign', { ...input, dateFieldId: own!.id, values: [] }))
      .rejects.toMatchObject({ code: 'INPUT', message: expect.stringContaining('Supply a value') });
    expect(review).toHaveBeenCalledOnce();
    review.mockResolvedValueOnce(false);
    const claimed = { ...input, dateFieldId: own!.id };
    await expect(run('pdf.fill_and_sign', claimed)).rejects.toMatchObject({ code: 'APPROVAL_DECLINED' });
    expect(signing.state({ id }).draft.fields.map(({ value }) => value)).toEqual([undefined, undefined, undefined]);
    const result = await run('pdf.fill_and_sign', claimed);
    expect(result.output).toMatchObject({ revision: 2, fields: [{ completed: true }, { completed: true }, { completed: false }], signedCopy: { signed: true } });
    expect(review).toHaveBeenLastCalledWith(expect.objectContaining({ rows: [
      { label: 'Sign here · Page 1 (1)', value: 'Sam Rivera (Sign here)' },
      { label: 'Date signed · Page 1 (2) · Your signing date', value },
    ] }));
  } finally { db.close(); }
});

test('a host deadline cancels the viewer signature prompt and clears its request', async () => {
  const { db, signing, run } = await fixture({ signaturePromptTimeoutMs: 1000 });
  const opened = deferred<void>();
  const caller: CommandCaller = { actor: 'agent', signal: new AbortController().signal, chatScope: {
    chooseInChat: async () => ({ choice: 'create' }), openPage: () => opened.resolve(),
  } };
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    const request = run('pdf.create_signature', { id, revision: 0 }, caller);
    // Surface an early command refusal instead of waiting for navigation that will never happen.
    await Promise.race([opened.promise, request]);
    const view = await run('pdf.view_state', { id });
    const { requestId } = (view.output as { signatureRequest: { requestId: string } }).signatureRequest;
    await vi.advanceTimersByTimeAsync(1000);
    expect((await run('pdf.view_state', { id })).output).not.toMatchObject({ signatureRequest: expect.anything() });
    expect((await request).output).toEqual({ status: 'cancelled' });
    await expect(run('pdf.signingRespond', { id, requestId, appearance: { kind: 'type', name: 'Sam Rivera', initials: 'SR', font: 'Allura' } }, { actor: 'user' }))
      .rejects.toMatchObject({ code: 'INPUT', message: expect.stringContaining('no longer available') });
    expect(signing.state({ id }).saved).toBeNull();
  } finally { vi.useRealTimers(); db.close(); }
});

test('the signature prompt has no default timer and can still be cancelled', async () => {
  const { db, run } = await fixture();
  const opened = deferred<void>();
  const controller = new AbortController();
  const caller: CommandCaller = { actor: 'agent', signal: controller.signal, chatScope: {
    chooseInChat: async () => ({ choice: 'create' }), openPage: () => opened.resolve(),
  } };
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    const request = run('pdf.create_signature', { id, revision: 0 }, caller);
    // Surface an early command refusal instead of waiting for navigation that will never happen.
    await Promise.race([opened.promise, request]);
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect((await run('pdf.view_state', { id })).output).toMatchObject({ signatureRequest: { requestId: expect.any(String) } });
    controller.abort();
    expect((await request).output).toEqual({ status: 'cancelled' });
  } finally { controller.abort(); vi.useRealTimers(); db.close(); }
});

test('the signature deadline covers the initial chat choice even if it never resolves', async () => {
  const { db, run } = await fixture({ signaturePromptTimeoutMs: 1000 });
  const prompted = deferred<AbortSignal>();
  const openPage = vi.fn();
  const caller: CommandCaller = { actor: 'agent', signal: new AbortController().signal, chatScope: {
    chooseInChat: ({ signal }) => { prompted.resolve(signal); return new Promise(() => {}); }, openPage,
  } };
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    const request = run('pdf.create_signature', { id, revision: 0 }, caller);
    const signal = await prompted.promise;
    await vi.advanceTimersByTimeAsync(1000);
    expect(signal.aborted).toBe(true);
    expect((await request).output).toEqual({ status: 'cancelled' });
    expect(openPage).not.toHaveBeenCalled();
  } finally { vi.useRealTimers(); db.close(); }
});

test('a drawn or uploaded signing image is limited to 4096 pixels a side', () => {
  const png = (width: number, height: number) => {
    const bytes = Buffer.alloc(33);
    bytes.write('89504e470d0a1a0a', 'hex');
    bytes.write('IHDR', 12);
    bytes.writeUInt32BE(width, 16);
    bytes.writeUInt32BE(height, 20);
    return { kind: 'image' as const, png: bytes.toString('base64') };
  };
  const drawn = (width: number, height: number) => ({ kind: 'draw', name: 'Sam Rivera', signature: png(width, height), initials: png(1, 1) }) as const;
  expect(() => checkAppearance(drawn(4096, 4096))).not.toThrow();
  expect(() => checkAppearance(drawn(4097, 1))).toThrow('4096 pixels');
  expect(() => checkAppearance(drawn(1, 4097))).toThrow('4096 pixels');
  expect(() => checkAppearance(drawn(900, 300), { width: 900, height: 300 })).not.toThrow();
  expect(() => checkAppearance(drawn(300, 900), { width: 900, height: 300 })).toThrow('900 by 300 pixels');
});

test('signature detection can continue past the first 200 suggestions', async () => {
  const { db, signing, run } = await fixture();
  try {
    const suggestions = Array.from({ length: 405 }, (_, index) => ({ ...position, page: index + 1, kind: 'signature' as const, source: 'text' as const, label: 'Signature' }));
    vi.spyOn(signing, 'detect').mockResolvedValue(suggestions);
    const { output } = await run('pdf.detect_sign_fields', { id });
    expect(output).toMatchObject({ omittedSuggestions: 205, nextOffset: 200, suggestions: suggestions.slice(0, 200) });
    expect((await run('pdf.detect_sign_fields', { id, offset: 200 })).output)
      .toMatchObject({ omittedSuggestions: 5, nextOffset: 400, suggestions: suggestions.slice(200, 400) });
    const last = (await run('pdf.detect_sign_fields', { id, offset: 400 })).output;
    expect(last).toMatchObject({ suggestions: suggestions.slice(400) });
    expect(last).not.toHaveProperty('nextOffset');
  } finally { db.close(); }
});

test('find text can page through blank IDs on a single page and use a later ID for placement', async () => {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([600, 800]);
  for (let index = 0; index < 205; index++) {
    page.drawRectangle({ x: 20 + (index % 20) * 28, y: 40 + Math.floor(index / 20) * 28, width: 12, height: 12, borderColor: rgb(0, 0, 0), borderWidth: 1 });
  }
  const { db, run } = await fixture({ pdfBytes: await pdf.save() });
  try {
    const input = { id, pages: [1], includeSummary: true };
    const first = (await run('pdf.find_text', input)).output as { matches: { blankId?: string }[] };
    expect(first).toMatchObject({ matchCount: 205, pages: [1], nextLineOffset: 200 });
    const last = (await run('pdf.find_text', { ...input, lineOffset: 200 })).output as { matches: { blankId: string }[] };
    expect(last).toMatchObject({ matchCount: 205, pages: [1] });
    expect(last).not.toHaveProperty('nextLineOffset');
    const firstIds = new Set(first.matches.flatMap(({ blankId }) => blankId ? [blankId] : []));
    expect(firstIds.size).toBe(200);
    expect(last.matches).toHaveLength(5);
    expect(last.matches.map(({ blankId }) => firstIds.has(blankId))).toEqual([false, false, false, false, false]);
    const result = await run('pdf.fill_fields', { id, revision: 0, placements: [{ blankId: last.matches[0]!.blankId, kind: 'checkbox', value: true }] });
    expect(result.output).toMatchObject({ fields: [{ kind: 'checkbox', completed: true }] });
  } finally { db.close(); }
});

test('a signing draft cannot exceed its field limit over several revisions', () => {
  const field = { ...position, kind: 'text' } as const;
  const current = { revision: 1, fields: Array.from({ length: 200 }, (_, i) => ({ ...field, id: String(i) })), appearances: {} };
  expect(() => updatedDraft({ current, change: { action: 'add', fields: [field] }, saved: null })).toThrow('200 fields');
  expect(() => planSigningBatch(current, null, { placements: [field] }, new Date().toISOString())).toThrow('200 fields');
  expect(updatedDraft({ current, change: { action: 'remove', fieldId: '0' }, saved: null }).fields).toHaveLength(199);
});

test('agent PDF inspection requires a chat even when the host allows the file', async () => {
  const { db, run } = await fixture();
  try {
    await expect(run('pdf.inspect', { id })).rejects.toThrow('Use this PDF tool from a chat run.');
  } finally { db.close(); }
});

test('PDF search clips text and reports the truncation', async () => {
  const { db, signing, run } = await fixture();
  try {
    const bounds = { x: 0, y: 0, width: 1, height: 1 };
    vi.spyOn(signing, 'layout').mockResolvedValue([
      { page: 1, text: [{ text: 'x'.repeat(40_000), ...bounds }], lines: [] },
    ]);
    const { output } = await run('pdf.find_text', { id, includeSummary: true });
    expect(output).toEqual({ matchCount: 1, pages: [1], noSelectableText: false, matches: [
      { page: 1, text: 'x'.repeat(32_000), bounds, source: 'text' },
      expect.objectContaining({ page: 1, source: 'text-truncated' }),
    ] });
  } finally { db.close(); }
});

test('PDF search reports every matching page and counts findings beyond the limit', async () => {
  const { db, signing, run } = await fixture();
  try {
    const bounds = { x: 0, y: 0, width: 1, height: 1 };
    vi.spyOn(signing, 'layout').mockResolvedValue([
      { page: 3, text: [{ text: 'Status', ...bounds }], lines: [] },
      { page: 1, text: [{ text: 'Status and status', ...bounds }], lines: [] },
    ]);
    const { output } = await run('pdf.find_text', { id, query: 'status', limit: 1 });
    expect(output).toEqual({ matchCount: 3, pages: [1, 3], noSelectableText: false, matches: [
      { page: 1, text: 'Status and status', bounds, source: 'text' },
    ] });
  } finally { db.close(); }
});

test('PDF search distinguishes a text layer with no matches from image-only pages', async () => {
  const { db, signing, run } = await fixture();
  try {
    const layout = vi.spyOn(signing, 'layout');
    layout.mockResolvedValueOnce([{ page: 1, text: [{ text: 'Other', x: 0, y: 0, width: 1, height: 1 }], lines: [] }]);
    layout.mockResolvedValueOnce([{ page: 1, text: [], lines: [] }]);
    const input = { id, query: 'status', includeSummary: true };
    expect((await run('pdf.find_text', input)).output).toEqual({ matchCount: 0, pages: [], noSelectableText: false, matches: [] });
    expect((await run('pdf.find_text', input)).output).toEqual({ matchCount: 0, pages: [], noSelectableText: true, matches: [] });
  } finally { db.close(); }
});

test('host limits for image bytes and fields are off until set', () => {
  const png = Buffer.alloc(100);
  png.write('89504e470d0a1a0a', 0, 'hex');
  png.write('IHDR', 12, 'ascii');
  png.writeUInt32BE(1, 16);
  png.writeUInt32BE(1, 20);
  const image = { kind: 'image' as const, png: png.toString('base64') };
  const drawn = { kind: 'draw', name: 'Sam Rivera', signature: image, initials: image } as const;
  expect(() => checkAppearance(drawn)).not.toThrow();
  expect(() => checkAppearance(drawn, { bytes: 100 })).not.toThrow();
  expect(() => checkAppearance(drawn, { bytes: 99 })).toThrow('The signing image is 100 bytes. Use one no larger than 99 bytes.');

  const field = { ...position, kind: 'text' } as const;
  const current = { revision: 1, fields: [{ ...field, id: 'one' }], appearances: {} };
  const add = { action: 'add' as const, fields: [field] };
  expect(updatedDraft({ current, change: add, saved: null }).fields).toHaveLength(2);
  expect(() => updatedDraft({ current, change: add, saved: null, maxFields: 1 })).toThrow('up to 1 fields');
  expect(() => planSigningBatch(current, null, { placements: [field] }, new Date().toISOString(), undefined, undefined, 1)).toThrow('up to 1 fields');
  // A host value cannot raise the built-in maximum.
  const full = { ...current, fields: Array.from({ length: 200 }, (_, i) => ({ ...field, id: String(i) })) };
  expect(() => updatedDraft({ current: full, change: add, saved: null, maxFields: 500 })).toThrow('up to 200 fields');
});

test('a host field limit reaches the signing service', async () => {
  const { db, signing } = await fixture({ maxFields: 1 });
  try {
    const field = { ...position, kind: 'text' } as const;
    await expect(async () => signing.update({ id, revision: 0, change: { action: 'add', fields: [field, field] } }))
      .rejects.toThrow('up to 1 fields');
  } finally { db.close(); }
});

test('a host find_text limit cuts for agents and people and says how much', async () => {
  const { db, signing, run } = await fixture({ maxFindTextChars: 10 });
  try {
    const bounds = { x: 0, y: 0, width: 1, height: 1 };
    vi.spyOn(signing, 'layout').mockResolvedValue([{ page: 1, text: [{ text: 'x'.repeat(25), ...bounds }], lines: [] }]);
    const { output } = await run('pdf.find_text', { id });
    expect(output).toEqual([
      { page: 1, text: 'x'.repeat(10), bounds, source: 'text' },
      expect.objectContaining({ source: 'text-truncated', reason: expect.stringContaining('15 characters were left out') }),
    ]);
  } finally { db.close(); }
});

test('PDF extraction can include OCR words with their source bounds and confidence', async () => {
  const ocr = vi.fn<PdfPageReader['ocr']>().mockResolvedValue({
    pages: [{ page: 1, words: [{ text: 'Total', left: 0.125, top: 0.25, right: 0.375, bottom: 0.5, confidence: 0.875 }] }],
    skipped: [{ page: 2, reason: 'timeout' }],
  });
  const { db, bytes, signing, run } = await fixture({ pageReader: { ocr, image: vi.fn() } });
  try {
    vi.spyOn(signing, 'layout').mockResolvedValue([
      { page: 1, text: [], lines: [] },
      { page: 2, text: [], lines: [] },
    ]);
    expect((await run('pdf.find_text', { id })).output).toEqual([]);
    expect((await run('pdf.find_text', { id, query: 'Total', includeOcr: false })).output).toEqual([]);
    expect(ocr).not.toHaveBeenCalled();

    const { output } = await run('pdf.find_text', { id, pages: [1, 2], includeOcr: true });
    expect(ocr).toHaveBeenCalledExactlyOnceWith({ bytes, pages: [1, 2], signal: undefined });
    expect(output).toEqual([
      { page: 1, text: 'Total', bounds: { x: 0.125, y: 0.25, width: 0.25, height: 0.25 }, confidence: 0.875, source: 'ocr' },
      { page: 2, text: '', bounds: { x: 0, y: 0, width: 0, height: 0 }, source: 'ocr-skipped', reason: 'timeout' },
    ]);
    const summary = await run('pdf.find_text', { id, pages: [1, 2], includeOcr: true, limit: 1 });
    expect(summary.output).toEqual({ matches: output, matchCount: 1, pages: [1], noSelectableText: true });
  } finally { db.close(); }
});

test('an unusable find_text limit is refused when commands are registered', async () => {
  await expect(fixture({ maxFindTextChars: 0 })).rejects.toThrow('maxFindTextChars must be a positive whole number');
});

test('an explicit OCR request reports unavailable scan pages without hiding selectable text', async () => {
  const { db, signing, run } = await fixture();
  try {
    const bounds = { x: 0, y: 0, width: 1, height: 1 };
    vi.spyOn(signing, 'layout').mockResolvedValue([
      { page: 1, text: [], lines: [] },
      { page: 2, text: [{ text: 'Total', ...bounds }], lines: [] },
    ]);
    const { output } = await run('pdf.find_text', { id, includeOcr: true });
    expect(output).toEqual([
      { page: 1, text: '', bounds: { x: 0, y: 0, width: 0, height: 0 }, source: 'ocr-skipped', reason: 'unavailable' },
      { page: 2, text: 'Total', bounds, source: 'text' },
    ]);
  } finally { db.close(); }
});

test('a paged blank search can also extract OCR words from the selected page', async () => {
  const ocr = vi.fn<PdfPageReader['ocr']>().mockResolvedValue({
    pages: [{ page: 1, words: [{ text: 'Date signed', left: 0.125, top: 0.25, right: 0.375, bottom: 0.5, confidence: 0.875 }] }],
    skipped: [],
  });
  const { db, bytes, signing, run } = await fixture({ pageReader: { ocr, image: vi.fn() } });
  try {
    const layout = vi.spyOn(signing, 'layout').mockResolvedValue([
      { page: 1, text: [], lines: [{ source: 'rule', x: 0.125, y: 0.75, width: 0.25 }], skippedLines: 200 },
    ]);
    const { output } = await run('pdf.find_text', { id, pages: [1], lineOffset: 200, includeOcr: true });
    expect(layout).toHaveBeenCalledExactlyOnceWith({ id, pages: [1], includeRules: undefined, lineOffset: 200 });
    expect(ocr).toHaveBeenCalledExactlyOnceWith({ bytes, pages: [1], signal: undefined });
    expect(output).toEqual({ matchCount: 202, pages: [1], noSelectableText: true, matches: [
      { page: 1, text: '', source: 'rule', bounds: { x: 0.125, y: 0.75, width: 0.25, height: 0 }, blankId: expect.stringMatching(/^blank-[a-f0-9]{20}$/u) },
      { page: 1, text: 'Date signed', source: 'ocr', bounds: { x: 0.125, y: 0.25, width: 0.25, height: 0.25 }, confidence: 0.875 },
    ] });
  } finally { db.close(); }
});

test('without a saved signature the owner’s own and unassigned date boxes can still be filled', () => {
  const at = '2026-12-22T12:00:00.000Z';
  const date = { ...position, kind: 'date' } as const;
  const fields = [{ ...date, id: 'own', label: 'Date signed' }, { ...date, id: 'other', signer: 'Alex Tenant', label: 'Date signed' },
    { ...date, id: 'open', signer: '' }, { ...date, id: 'named', signer: '', label: 'Alex Tenant signature date' }];
  const draft = { revision: 1, signer: 'Sam Rivera', fields, appearances: {} };
  const fill = (fieldId: string) => planSigningBatch(draft, null, { values: [{ fieldId, value: '2026-12-22' }] }, at);
  for (const fieldId of ['own', 'open']) expect(fill(fieldId).updates.get(fieldId)?.after.value).toMatchObject({ kind: 'text' });
  for (const fieldId of ['other', 'named']) expect(() => fill(fieldId)).toThrow('Only the owner');
  const placed = planSigningBatch(draft, null, { placements: [{ ...date, initialValue: '2026-12-22' }, { ...date, signer: '', initialValue: '2026-12-22' }] }, at);
  expect(placed.created.size).toBe(2);
  // Nothing on a draft with several signers is newly dated unasked.
  expect(planSigningBatch(draft, null, { finish: true }, at).updates.size).toBe(0);
});

test('an unassigned date box is fillable beside another signer, with or without a saved signature', () => {
  const at = '2026-12-22T12:00:00.000Z';
  const date = { ...position, kind: 'date', signer: '' } as const;
  const draft = { revision: 1, signer: null, fields: [{ ...date, id: 'open' }, { ...date, id: 'other', signer: 'Alex Tenant' }], appearances: {} };
  const saved = { kind: 'type', name: 'Sam Rivera', initials: 'SR', font: 'Allura' } as const;
  for (const appearance of [saved, null]) {
    expect(planSigningBatch(draft, appearance, { values: [{ fieldId: 'open', value: '2026-12-22' }] }, at).updates.size).toBe(1);
  }
});

test('find text reaches every blank across pages', async () => {
  const pdf = await PDFDocument.create();
  for (let pageIndex = 0; pageIndex < 12; pageIndex++) {
    const page = pdf.addPage([600, 800]);
    for (let index = 0; index < 30; index++) {
      page.drawRectangle({ x: 20 + (index % 10) * 40, y: 40 + Math.floor(index / 10) * 40, width: 12, height: 12, borderColor: rgb(0, 0, 0), borderWidth: 1 });
    }
  }
  const { db, run } = await fixture({ pdfBytes: await pdf.save() });
  try {
    type Found = { matchCount: number; nextLineOffset?: number; matches: { page: number; blankId?: string; source: string; reason?: string }[] };
    const find = async (lineOffset?: number) => (await run('pdf.find_text', { id, includeSummary: true, lineOffset })).output as Found;
    const first = await find();
    expect(first).toMatchObject({ matchCount: 360, nextLineOffset: 200 });
    expect(first.matches.find(({ source }) => source === 'lines-skipped')?.reason).toContain('160 more blank lines were left out');
    const second = await find(first.nextLineOffset);
    expect(second.matchCount).toBe(360);
    expect(second).not.toHaveProperty('nextLineOffset');
    const ids = [...first.matches, ...second.matches].flatMap(({ blankId }) => blankId ? [blankId] : []);
    expect(ids).toHaveLength(360);
    expect(new Set(ids).size).toBe(360);
    // Every returned ID can be used, including those on the page the window split and the pages after it.
    const placements = [second.matches[0]!, second.matches.at(-1)!].map(({ blankId }) => ({ blankId, kind: 'checkbox', value: true }));
    const filled = await run('pdf.fill_fields', { id, revision: 0, placements });
    expect(filled.output).toMatchObject({ fields: [{ page: 7, completed: true }, { page: 12, completed: true }] });
  } finally { db.close(); }
});

test('repeating Finish with the same revision returns the signed draft', async () => {
  const { db, signing, run, review } = await fixture();
  try {
    signing.adopt({ appearance: { kind: 'type', name: 'Sam Rivera', initials: 'SR', font: 'Allura' } });
    const added = await signing.update({ id, revision: 0, change: { action: 'add', fields: [{ ...position, kind: 'signature' }] } });
    await signing.update({ id, revision: 1, change: { action: 'apply', fieldId: added.fields[0]!.id } });
    const signed = await signing.finish({ id, revision: 2 }, 'user');
    await expect(signing.finish({ id, revision: 2 }, 'user')).resolves.toEqual(signed);
    for (const caller of [{ actor: 'user' }, { actor: 'agent' }] as const) {
      expect((await run('pdf.finish_signing', { id, revision: 2 }, caller)).output).toMatchObject({ revision: 3, signedCopy: signed.signedCopy });
    }
    expect(review).toHaveBeenLastCalledWith(expect.objectContaining({ detail: expect.stringContaining('already saved') }));
    for (const revision of [1, 4]) {
      await expect(signing.finish({ id, revision }, 'user')).rejects.toThrow('The signing draft changed');
      await expect(run('pdf.finish_signing', { id, revision })).rejects.toThrow('The signing draft changed');
    }
    expect(db.prepare('SELECT * FROM pdf_signing_audit').all()).toHaveLength(1);
    // A new draft ends the repeat: the old revision no longer names what is on screen.
    signing.newDraft({ id, revision: 3 });
    await expect(signing.finish({ id, revision: 2 }, 'user')).rejects.toThrow('The signing draft changed');
  } finally { db.close(); }
});
