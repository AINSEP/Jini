import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, vi } from 'vitest';
import { CommandRefusal } from '../src/pdf/command-errors.js';
import type { PdfToolLibrary } from '../src/pdf/core/pdf-library.js';
import { createNodePdf } from '../src/pdf/adapters/node.js';
import { createPdfLibrary } from '../src/pdf/core/pdf-library.js';
import { runPdfCommand, type PdfCommandDefinition, type PdfToolRegistry } from '../src/pdf/tools/command.js';
import { registerSigningCommands } from '../src/pdf/tools/signing-commands.js';
import { registerPdfCommands } from '../src/pdf/tools/viewer-tools.js';
import { memorySigningHost, sourceId as id } from './fixtures/memory-signing-host.js';

const field = { kind: 'signature', page: 1, x: 0.15, y: 0.45, width: 0.22, height: 0.055, required: true, signer: 'Sam Rivera' } as const;
const appearance = { kind: 'type', name: 'Sam Rivera', initials: 'SR', font: 'Allura' } as const;
const refusal = 'The PDF is unavailable in this session.';

async function fixture() {
  const host = await memorySigningHost();
  const signing = host.signer({ workspaceId: 'north', personId: 'alex' });
  await signing.update({ id, revision: 0, change: { action: 'add', fields: [field] } });
  await signing.adopt({ appearance });
  const entry = async (input: { id: string }) => host.source.entry({ workspaceId: 'north', id: input.id });
  const library: PdfToolLibrary = {
    entry, read: async (input) => host.source.read({ workspaceId: 'north', id: input.id }),
    list: async () => [], add: async () => [], share: async () => {}, rename: async (input) => (await entry(input))!,
  };
  const access = { allowed: true };
  const definitions = new Map<string, PdfCommandDefinition>();
  const registry: PdfToolRegistry = { register: (definition) => { definitions.set(definition.id, definition); } };
  registerSigningCommands({ registry, signing, library, requireAccess: async () => {
    if (!access.allowed) throw new CommandRefusal('INPUT', refusal);
  } });
  const run = (tool: string, input: unknown, review = async () => true) =>
    runPdfCommand(definitions.get(tool)!, input, { actor: 'user' }, review);
  return { host, signing, library, access, run };
}

test('an asynchronous access refusal stops a command before it has any effect', async () => {
  const { host, signing, access, run } = await fixture();
  const before = await signing.state({ id });
  const fieldId = before.draft.fields[0]!.id;
  access.allowed = false;
  for (const [tool, input] of [
    ['pdf.add_field', { id, revision: 1, field }],
    ['pdf.set_signer', { id, revision: 1, signer: 'Someone Else' }],
    ['pdf.remove_field', { id, revision: 1, fieldId }],
    ['pdf.apply_saved_signature', { id, revision: 1 }],
    ['pdf.fill_and_sign', { id, revision: 1 }],
  ] as const) await expect(run(tool, input)).rejects.toThrow(refusal);
  expect(await signing.state({ id })).toEqual(before);
  expect(host.publications).toHaveLength(0);
});

test('access withdrawn during approval publishes nothing', async () => {
  const { host, access, run } = await fixture();
  const review = vi.fn(async () => { access.allowed = false; return true; });
  await expect(run('pdf.fill_and_sign', { id, revision: 1 }, review)).rejects.toThrow('changed during approval');
  expect(review).toHaveBeenCalledOnce();
  expect(host.publications).toHaveLength(0);
});

test('a PDF an asynchronous library does not have is refused', async () => {
  const { signing, library } = await fixture();
  const definitions = new Map<string, PdfCommandDefinition>();
  registerPdfCommands({
    registry: { register: (definition) => { definitions.set(definition.id, definition); } },
    api: createNodePdf(), library, signing, canAccess: () => true, changed: () => {},
    importPdfs: async () => [], exportPdf: async () => false, loadAsset: async () => new Uint8Array(),
    readPdf: async () => ({ bytes: new Uint8Array(), name: 'Original.pdf' }), invokeAsUser: async () => {},
  });
  await expect(runPdfCommand(definitions.get('pdf.view_state')!, { id: '00000000-0000-4000-8000-000000000009' }, { actor: 'user' }))
    .rejects.toThrow(refusal);
});

test('a library that cannot wait for a check refuses it and keeps the name', async () => {
  const item = { id, created: '2026-12-20', name: 'Original.pdf', mime: 'application/pdf', size: 1, sha256: 'digest', source: 'import', shared: true };
  const renamed = vi.fn();
  const library = createPdfLibrary({ library: {
    get: () => item, list: () => ({ items: [item], more: false }), read: async () => new Uint8Array(1),
    save: async () => item, saveBatch: async () => [], share: async () => {},
    rename: async ({ authorize }) => { authorize?.(item); renamed(); return item; },
  } });
  await expect(library.rename({ id, name: 'Other', authorize: async () => { throw new CommandRefusal('INPUT', refusal); } }))
    .rejects.toThrow('This access check is asynchronous');
  expect(renamed).not.toHaveBeenCalled();
});

test('an assistant import by path waits for approval of that exact file', async () => {
  const { signing, library } = await fixture();
  const file = join(await mkdtemp(join(tmpdir(), 'pdf-import-')), 'contract.pdf');
  await writeFile(file, 'first');
  const readPdf = vi.fn(async () => ({ bytes: new Uint8Array(1), name: 'contract.pdf' }));
  const definitions = new Map<string, PdfCommandDefinition>();
  registerPdfCommands({
    registry: { register: (definition) => { definitions.set(definition.id, definition); } },
    api: createNodePdf(), library, signing, canAccess: () => true, changed: () => {},
    importPdfs: async () => [], exportPdf: async () => false, loadAsset: async () => new Uint8Array(),
    readPdf, invokeAsUser: async () => {},
  });
  const run = (review: () => Promise<boolean>) =>
    runPdfCommand(definitions.get('pdf.import')!, { path: file }, { actor: 'agent' }, review);
  await expect(run(async () => false)).rejects.toThrow();
  await expect(run(async () => { await writeFile(file, 'another file'); return true; })).rejects.toThrow('changed during approval');
  expect(readPdf).not.toHaveBeenCalled();
});
