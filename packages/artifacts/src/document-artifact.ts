import type { ArtifactRecord, ArtifactStore } from './store.js';

/** Opaque identity and revision; resolving or granting access remains the host's responsibility. */
export interface ArtifactDocumentLink { readonly id: string; readonly revision: string }
export interface DocumentChart {
  readonly type: 'bar' | 'line' | 'pie';
  readonly worksheet: string;
  /** Absolute A1 rectangle in the saved worksheet, not a frozen copy of chart values. */
  readonly range: string;
}
export interface ArtifactSlide {
  readonly id: string; readonly title: string; readonly body: string; readonly notes?: string;
}
interface DocumentArtifactBase {
  readonly version: 1; readonly title: string; readonly document: ArtifactDocumentLink;
}
export type DocumentArtifact = DocumentArtifactBase & (
  { readonly kind: 'chart'; readonly chart: DocumentChart } |
  { readonly kind: 'slides'; readonly slides: readonly ArtifactSlide[] }
);

/** A document artifact failed validation. Messages describe the field without echoing its value. */
export class DocumentArtifactError extends Error {
  constructor(readonly code: 'DOCUMENT_ARTIFACT_INVALID' | 'DOCUMENT_ARTIFACT_TOO_LARGE' | 'DOCUMENT_ARTIFACT_INVALID_JSON', message: string) {
    super(message);
    this.name = 'DocumentArtifactError';
  }
}

function record({ value }: { value: unknown }, _options = {}): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new DocumentArtifactError('DOCUMENT_ARTIFACT_INVALID', 'Expected a document artifact object');
  return value as Record<string, unknown>;
}

function text({ value, field, max }: { value: unknown; field: string; max: number }, { allowEmpty = false } = {}): string {
  if (typeof value !== 'string' || value.length > max || (!allowEmpty && !value.trim())) throw new DocumentArtifactError('DOCUMENT_ARTIFACT_INVALID', `Invalid document artifact ${field}. Expected ${allowEmpty ? 0 : 1}–${max} characters.`);
  return value;
}

function cell({ column, row }: { column: string; row: string }, _options = {}): [number, number] {
  let index = 0;
  for (const character of column) index = index * 26 + character.charCodeAt(0) - 64;
  const number = Number(row);
  if (index > 16384 || number < 1 || number > 1048576) throw new DocumentArtifactError('DOCUMENT_ARTIFACT_INVALID', 'Worksheet range is out of bounds');
  return [index, number];
}

function chartOf({ value }: { value: unknown }, _options = {}): DocumentChart {
  const chart = record({ value });
  if (typeof chart.type !== 'string' || !['bar', 'line', 'pie'].includes(chart.type)) throw new DocumentArtifactError('DOCUMENT_ARTIFACT_INVALID', 'Unsupported document chart');
  const range = text({ value: chart.range, field: 'chart range', max: 64 });
  const match = /^\$?([A-Z]{1,3})\$?([1-9]\d*):\$?([A-Z]{1,3})\$?([1-9]\d*)$/.exec(range);
  if (!match) throw new DocumentArtifactError('DOCUMENT_ARTIFACT_INVALID', 'Expected an A1 worksheet rectangle');
  const start = cell({ column: match[1]!, row: match[2]! });
  const end = cell({ column: match[3]!, row: match[4]! });
  if (start[0] > end[0] || start[1] > end[1]) throw new DocumentArtifactError('DOCUMENT_ARTIFACT_INVALID', 'Worksheet range is reversed');
  return { type: chart.type as DocumentChart['type'], range, worksheet: text({ value: chart.worksheet, field: 'worksheet name', max: 128 }) };
}

function slidesOf({ value }: { value: unknown }, _options = {}): ArtifactSlide[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > 100) throw new DocumentArtifactError('DOCUMENT_ARTIFACT_INVALID', 'Expected 1 to 100 editable slides');
  const ids = new Set<string>();
  return value.map(value => {
    const slide = record({ value });
    const id = text({ value: slide.id, field: 'slide ID', max: 128 });
    if (ids.has(id)) throw new DocumentArtifactError('DOCUMENT_ARTIFACT_INVALID', 'Duplicate slide ID');
    ids.add(id);
    return { id, title: text({ value: slide.title, field: 'slide title', max: 200 }), body: text({ value: slide.body, field: 'slide body', max: 20000 }, { allowEmpty: true }),
      ...(slide.notes === undefined ? {} : { notes: text({ value: slide.notes, field: 'slide notes', max: 20000 }, { allowEmpty: true }) }) };
  });
}

/** Validate both tool-produced drafts and persisted content before exposing it to a viewer. */
export function parseDocumentArtifact({ value }: { value: unknown }, _options = {}): DocumentArtifact {
  const source = record({ value });
  if (source.version !== 1) throw new DocumentArtifactError('DOCUMENT_ARTIFACT_INVALID', 'Unsupported document artifact version');
  const document = record({ value: source.document });
  const base: DocumentArtifactBase = { version: 1, title: text({ value: source.title, field: 'title', max: 200 }),
    document: { id: text({ value: document.id, field: 'document ID', max: 128 }), revision: text({ value: document.revision, field: 'document revision', max: 128 }) } };
  if (source.kind === 'chart') return { ...base, kind: 'chart', chart: chartOf({ value: source.chart }) };
  if (source.kind === 'slides') return { ...base, kind: 'slides', slides: slidesOf({ value: source.slides }) };
  throw new DocumentArtifactError('DOCUMENT_ARTIFACT_INVALID', 'Unsupported document artifact kind');
}

/** Reuse the host's existing ArtifactStore, including its durable adapter and taxonomy checks. */
export async function saveDocumentArtifact({ store, name, artifact }: {
  store: ArtifactStore; name: string; artifact: unknown;
}, _options = {}): Promise<ArtifactRecord> {
  const validated = parseDocumentArtifact({ value: artifact });
  const content = JSON.stringify(validated);
  if (new TextEncoder().encode(content).byteLength > 4 * 1024 * 1024) throw new DocumentArtifactError('DOCUMENT_ARTIFACT_TOO_LARGE', 'Document artifact exceeds 4 MiB.');
  return store.create({ name, content, artifactManifest: {
    kind: validated.kind, renderer: 'document-artifact', title: validated.title, exports: ['json'],
    sourceContextId: validated.document.id, metadata: { document: validated.document },
  } });
}

export async function readDocumentArtifact({ store, name }: {
  store: ArtifactStore; name: string;
}, _options = {}): Promise<DocumentArtifact | null> {
  const saved = await store.get({ name });
  if (!saved) return null;
  if (saved.content.byteLength > 4 * 1024 * 1024) throw new DocumentArtifactError('DOCUMENT_ARTIFACT_TOO_LARGE', 'Document artifact exceeds 4 MiB.');
  let value: unknown;
  try {
    value = JSON.parse(new TextDecoder().decode(saved.content));
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    throw new DocumentArtifactError('DOCUMENT_ARTIFACT_INVALID_JSON', 'Stored document artifact is not valid JSON.');
  }
  return parseDocumentArtifact({ value });
}

/** Pass this record as createSurface.surfaceProperties; normal surface snapshots retain it.
 * An artifact link conveys identity, never authority to read the linked document. */
export function documentArtifactSurfaceProperties({ name, artifact }: {
  name: string; artifact: unknown;
}, _options = {}): Record<string, unknown> {
  const validated = parseDocumentArtifact({ value: artifact });
  return { 'jini/document-artifact': { name: text({ value: name, field: 'artifact name', max: 260 }), kind: validated.kind, document: validated.document } };
}
