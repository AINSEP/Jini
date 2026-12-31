import { z } from 'zod';
import { OfficeError } from '../core/errors.js';
import type { OfficeAbortSignal, RevisionMatch, SourceRef } from '../storage.js';
import { checkCancellation } from '../core/files.js';
import type { DocExport, DocPort, EditorTarget } from '../docs/types.js';
import type { WorkbookExport, WorkbookPort } from '../spreadsheets/repository.js';
import type { Artifact, ArtifactLinkRef, ArtifactRef, OfficeArtifacts, OfficeFile } from '../export.js';

// Legacy renderer and agent input. New adapter formats are negotiated through the typed port.
export const editorExportInput = z.strictObject({
  id: z.uuid(),
  node: z.string().regex(/^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/u).optional(),
  revision: z.number().int().positive(),
  format: z.enum(['csv', 'xlsx', 'docx', 'pdf', 'md', 'html']),
  sheet: z.string().trim().min(1).max(31).regex(/^[^\\/*?:[\]]+$/u).optional(),
});

export type ExportFormat = z.infer<typeof editorExportInput>['format'] | 'pptx' | 'png';
export type SavedExportRequest = Omit<z.infer<typeof editorExportInput>, 'format'> & {
  format: ExportFormat;
  signal?: OfficeAbortSignal | undefined;
};
export type ArtifactDestination = {
  ref: ArtifactRef;
  expectedRevision: number | null;
  links?: readonly ArtifactLinkRef[];
};

type ResolvedSource = RevisionMatch<SourceRef> & { trashed: boolean };
export type SavedExportSource =
  | (ResolvedSource & { piece: 'docs'; target: EditorTarget })
  | (ResolvedSource & { piece: 'spreadsheets'; target: Pick<WorkbookExport, 'ref'> })
  | (ResolvedSource & { piece: 'slides' | 'pdf'; target: string });
type Resolved<Piece extends SavedExportSource['piece']> = Extract<SavedExportSource, { piece: Piece }>;
export type SavedExportAdapter<Source = SavedExportSource> =
  (source: Source, input: SavedExportRequest) => Promise<OfficeFile>;

export interface SavedExportHost {
  resolve(input: SavedExportRequest): Promise<SavedExportSource>;
  artifacts: Pick<OfficeArtifacts, 'save'>;
  docs?: Pick<DocPort, 'export'>;
  spreadsheets?: Pick<WorkbookPort, 'export'>;
  slidesExport?: SavedExportAdapter<ResolvedSource & { piece: 'slides'; target: string }>;
  pdfExport?: SavedExportAdapter<ResolvedSource & { piece: 'pdf'; target: string }>;
}

function missing(piece: string): never {
  throw new OfficeError('missing-capability', `The host has not connected the ${piece} export adapter.`);
}

function wrongFormat(piece: string, format: ExportFormat): never {
  throw new OfficeError('bad-format', `The ${piece} export adapter does not support ${format}.`);
}

function renderDoc(host: SavedExportHost, { target }: Resolved<'docs'>, { format, revision }: SavedExportRequest) {
  if (format !== 'docx' && format !== 'pdf' && format !== 'md' && format !== 'html') wrongFormat('document', format);
  if (!host.docs) missing('document');
  const request: DocExport = { ...target, expectedRevision: revision, format };
  return host.docs.export(request);
}

function renderSpreadsheet(host: SavedExportHost, { target }: Resolved<'spreadsheets'>, request: SavedExportRequest) {
  const { format, revision, sheet } = request;
  if (format !== 'csv' && format !== 'xlsx') wrongFormat('spreadsheet', format);
  if (!host.spreadsheets) missing('spreadsheet');
  return host.spreadsheets.export({ ...target, expectedRevision: revision, format, sheet });
}

function dispatch(host: SavedExportHost, source: SavedExportSource, input: SavedExportRequest) {
  switch (source.piece) {
    case 'docs': return renderDoc(host, source, input);
    case 'spreadsheets': return renderSpreadsheet(host, source, input);
    case 'slides':
      return host.slidesExport?.({ ...source, piece: 'slides' }, input) ?? missing('slides');
    case 'pdf':
      return host.pdfExport?.({ ...source, piece: 'pdf' }, input) ?? missing('PDF');
  }
}

const mimes: Record<ExportFormat, string[]> = {
  csv: ['text/csv'],
  xlsx: ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'],
  docx: ['application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
  pdf: ['application/pdf'],
  md: ['text/markdown', 'text/plain'],
  html: ['text/html'],
  pptx: ['application/vnd.openxmlformats-officedocument.presentationml.presentation'],
  png: ['image/png'],
};

function validateFile(file: OfficeFile, format: ExportFormat) {
  const mime = file.mimeType.split(';')[0]?.trim().toLowerCase();
  // The codec controls the filename, but publication keeps the requested extension and media type.
  if (!file.name.toLowerCase().endsWith('.' + format) || !mime || !mimes[format].includes(mime)) {
    throw new OfficeError('bad-format', `The exporter did not produce a valid ${format} filename and media type.`);
  }
}

type ExportWarnings = { warnings?: readonly string[] | undefined };

function exportWarnings({ warnings }: ExportWarnings) {
  return warnings?.length ? { warnings } : {};
}

export function createSavedExporter(host: SavedExportHost) {
  async function read(input: SavedExportRequest) {
    checkCancellation(input.signal, 'export');
    const source = await host.resolve(input);
    // Resolve the saved catalog entry before loading a codec or producing bytes.
    if (source.trashed) throw new OfficeError('trashed', 'Restore the Office file before exporting it.');
    if (source.expectedRevision !== input.revision) throw new OfficeError('stale-revision', 'The Office file changed. Read its saved revision before exporting.');
    checkCancellation(input.signal, 'export');
    const file: OfficeFile & ExportWarnings = await dispatch(host, source, input);
    checkCancellation(input.signal, 'export');
    validateFile(file, input.format);
    return { file, source };
  }

  return {
    async render(input: SavedExportRequest): Promise<OfficeFile & ExportWarnings> {
      return (await read(input)).file;
    },
    async publish(input: SavedExportRequest, destination: ArtifactDestination): Promise<Artifact & ExportWarnings> {
      const { ref, expectedRevision, links } = destination;
      const { file, source } = await read(input);
      const artifact = await host.artifacts.save({
        ref, file, ...(links && { links }),
        ifMatch: { source: { ref: source.ref, expectedRevision: input.revision }, destination: expectedRevision },
      }, input.signal);
      return { ...artifact, ...exportWarnings(file) };
    },
  };
}

type SavedExporter = ReturnType<typeof createSavedExporter>;
export type ExportArtifact = { libraryId: string; name: string; reference: string; path: string };

export function officeExportAction(
  exporter: SavedExporter,
  destinationFor: (input: SavedExportRequest, chatId: string) => Promise<ArtifactDestination>,
  describe: (artifact: Artifact) => ExportArtifact,
) {
  return {
    id: 'office.export' as const,
    input: editorExportInput,
    async apply(
      input: z.infer<typeof editorExportInput>,
      caller: { actor: 'agent' | 'user'; signal?: OfficeAbortSignal; chatScope?: { libraryChatId?: string } },
    ) {
      const request = { ...input, signal: caller.signal };
      checkCancellation(request.signal, 'export');
      // User callers use the renderer byte reply and deliver it through their own host.
      if (caller.actor === 'user') {
        const file = await exporter.render(request);
        return { name: file.name, mime: file.mimeType, bytes: file.bytes, ...exportWarnings(file) };
      }
      const chatId = caller.chatScope?.libraryChatId;
      if (!chatId) throw new OfficeError('invalid-data', 'Office export requires an active chat.');
      const artifact = await exporter.publish(request, await destinationFor(request, chatId));
      return { ...describe(artifact), ...exportWarnings(artifact), pendingSuggestions: 0 };
    },
  };
}
