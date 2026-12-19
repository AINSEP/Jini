import { expect, test, vi } from 'vitest';
import { providerOk } from '../provider-registry.js';
import { defineProviderEntry } from '../provider-entry.js';
import type { Doc, ExportResult } from '../contracts/model.js';
import { assertSharedRender, runProviderEntryConformance } from '../provider-entry/testkit.js';

const makeEntry = () => ({
  id: 'sample',
  provider: defineProviderEntry({
    contract: 'sample', port: { kind: 'operation', methods: ['read'] }, version: 1, credentialKeys: [], capabilities: ['read', 'write'],
    supports: request => request === 'read' || request === 'write',
    load: async () => ({ read: async () => providerOk({ value: 42 }) }),
  }),
});
runProviderEntryConformance(test, { makeEntry, sampleRequest: capability => capability });

test('kit catches bad ids, fresh loads, ignored signals and overstated capabilities and disposes each fixture', async () => {
  const cases: (() => Promise<void>)[] = [];
  const dispose = vi.fn(async () => {});
  runProviderEntryConformance((_, run) => cases.push(run), {
    makeEntry: () => ({
      id: 'bad-id',
      provider: { ...makeEntry().provider, dispose, load: async () => ({ read: async () => providerOk({ value: 42 }) }) },
    }),
    sampleRequest: capability => capability === 'write' ? 'unsupported' : capability,
  });
  expect(cases).toHaveLength(5);
  await expect(cases[0]!()).rejects.toThrow('Invalid provider id');
  await expect(cases[1]!()).rejects.toThrow('one shared load promise');
  await expect(cases[2]!()).rejects.toThrow('Aborted load succeeded');
  await expect(cases[3]!()).resolves.toBeUndefined();
  await expect(cases[4]!()).rejects.toThrow('Unsupported advertised capability: write');
  expect(dispose).toHaveBeenCalledTimes(5);
});

test('renders shared document content without reading or forwarding any native namespace', async () => {
  const native = vi.fn(() => ({ editor: { revision: 4 }, other: ['opaque'] }));
  const doc: Doc = {
    schemaVersion: 1, type: 'doc',
    content: [{ type: 'paragraph', content: [{ type: 'text', text: 'hello', marks: [{ type: 'bold' }] }] }],
    get native() { return native(); },
  };
  await assertSharedRender(doc, async shared => {
    expect('native' in shared).toBe(false);
    expect(shared.schemaVersion).toBe(1);
    const node = shared.content[0]?.content?.[0];
    const rendered = node?.marks?.[0]?.type === 'bold' ? `<b>${node.text}</b>` : node?.text;
    return rendered === '<b>hello</b>';
  });
  expect(native).not.toHaveBeenCalled();
  expect(Object.hasOwn(doc, 'native')).toBe(true);
});

test('rejects a renderer that depends on native data and propagates rendering errors', async () => {
  const doc: Doc = { schemaVersion: 1, type: 'doc', content: [], native: { editor: { value: 'private' } } };
  await expect(assertSharedRender(doc, shared => 'native' in shared))
    .rejects.toThrow('Could not render from shared fields alone.');
  const failure = new Error('missing paragraph');
  await expect(assertSharedRender(doc, async () => { throw failure; })).rejects.toBe(failure);
});

test('export operations preserve loss reports including an explicit lossless result', async () => {
  const provider = defineProviderEntry({
    contract: 'text', version: 1, port: { kind: 'operation', methods: ['export'] },
    capabilities: ['plain'], credentialKeys: [],
    load: async () => ({
      export: async (doc: Doc) => providerOk<ExportResult<string>>({ value: {
        output: doc.content.map(node => node.text).join(''),
        dropped: doc.content.flatMap(node => node.marks?.map(mark => mark.type) ?? []),
      } }),
    }),
  });
  const port = await provider.load({});
  for (const names of [[], ['bold', 'italic']]) {
    const doc: Doc = { schemaVersion: 1, type: 'doc', content: [
      { type: 'text', text: 'hello', marks: names.map(type => ({ type })) },
    ] };
    expect(await port.export(doc)).toEqual({ status: 'ok', value: { output: 'hello', dropped: names } });
  }
});
