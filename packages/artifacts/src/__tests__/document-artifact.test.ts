import { expect, it } from 'vitest';
import { createInMemoryArtifactStore } from '../store.js';
import { readDocumentArtifact, saveDocumentArtifact, parseDocumentArtifact, documentArtifactSurfaceProperties } from '../document-artifact.js';

const chart = { version: 1 as const, kind: 'chart' as const, document: { id: 'budget', revision: 'r2' },
  title: 'Category spending', chart: { type: 'pie' as const, worksheet: 'November', range: 'A1:B5' } };
const slides = { version: 1 as const, kind: 'slides' as const, document: { id: 'brief', revision: 'r1' },
  title: 'Bike clinic', slides: [{ id: 'intro', title: 'Welcome', body: 'Meet at the south gate', notes: 'Safety briefing first' }] };
function store() {
  return createInMemoryArtifactStore({}, { taxonomy: { allowedKinds: new Set(['chart', 'slides']),
    allowedRenderers: new Set(['document-artifact']), allowedExports: new Set(['json']) } });
}

it.each([chart, slides])('saves and reopens editable $kind content through the existing ArtifactStore', async artifact => {
  const persistence = store();
  const record = await saveDocumentArtifact({ store: persistence, name: 'draft.json', artifact });
  expect(record.manifest.kind).toBe(artifact.kind);
  expect(record.manifest.metadata?.document).toEqual(artifact.document);
  expect(await readDocumentArtifact({ store: persistence, name: 'draft.json' })).toEqual(artifact);
  expect(await readDocumentArtifact({ store: persistence, name: 'missing.json' })).toBeNull();
});

it('preserves a chart range and document revision when editing its title', async () => {
  const persistence = store();
  await saveDocumentArtifact({ store: persistence, name: 'budget.json', artifact: chart });
  await saveDocumentArtifact({ store: persistence, name: 'budget.json', artifact: { ...chart, title: 'Updated budget' } });
  expect(await readDocumentArtifact({ store: persistence, name: 'budget.json' })).toEqual({ ...chart, title: 'Updated budget' });
});

it.each([
  { ...chart, document: { id: '', revision: 'r1' } },
  { ...chart, chart: { ...chart.chart, range: 'A0:B5' } },
  { ...chart, chart: { ...chart.chart, range: 'B5:A1' } },
  { ...chart, chart: { ...chart.chart, type: 'script' } },
  { ...slides, slides: [{ id: 'same', title: 'a', body: '' }, { id: 'same', title: 'b', body: '' }] },
  { ...slides, slides: [] },
  { ...slides, version: 2 },
])('refuses malformed document artifacts before saving: %j', async artifact => {
  const persistence = store();
  expect(() => parseDocumentArtifact({ value: artifact })).toThrow();
  await expect(saveDocumentArtifact({ store: persistence, name: 'bad.json', artifact })).rejects.toThrow();
  expect(await persistence.list()).toEqual([]);
});

it('links a persistent surface to the saved document artifact without embedding access credentials', () => {
  expect(documentArtifactSurfaceProperties({ name: 'budget.chart.json', artifact: chart })).toEqual({
    'jini/document-artifact': { name: 'budget.chart.json', kind: 'chart', document: chart.document },
  });
});

it.each([
  { label: 'truncated JSON', content: '{' },
  { label: 'non-JSON artifact text', content: 'private artifact text' },
])('refuses $label when a document artifact is reopened', async ({ content }) => {
  const persistence = store();
  await persistence.create({ name: 'broken.json', content, artifactManifest: { kind: 'chart', renderer: 'document-artifact', exports: ['json'] } });
  await expect(readDocumentArtifact({ store: persistence, name: 'broken.json' })).rejects.toMatchObject({
    code: 'DOCUMENT_ARTIFACT_INVALID_JSON', message: 'Stored document artifact is not valid JSON.',
  });
});

it('rejects oversized slide sources before storing an artifact that cannot be reopened', async () => {
  const persistence = store();
  const artifact = { ...slides, slides: Array.from({ length: 80 }, (_, id) => ({ id: String(id), title: 'Slide', body: '€'.repeat(20000) })) };
  await expect(saveDocumentArtifact({ store: persistence, name: 'large.json', artifact })).rejects.toMatchObject({
    code: 'DOCUMENT_ARTIFACT_TOO_LARGE', message: 'Document artifact exceeds 4 MiB.',
  });
  expect(await persistence.list()).toEqual([]);
});
