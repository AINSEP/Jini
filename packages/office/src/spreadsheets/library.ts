import { OfficeError } from '../core/errors.js';
import type { ArtifactLinkRef, ArtifactRef, OfficeArtifacts, OfficeFile } from '../export.js';
import type { RevisionMatch, SourceRef } from '../storage.js';
import { sheetFormat } from './limits.js';
import type { SheetEdit } from './ports.js';
import type { Sheets } from './service.js';

export interface SpreadsheetLibrarySource {
  file: OfficeFile;
  match: RevisionMatch<SourceRef>;
}

export interface SpreadsheetLibraryHost<Context, Item> {
  artifacts: OfficeArtifacts;
  read(reference: string, context: Context): Promise<SpreadsheetLibrarySource>;
  destination(context: Context): ArtifactRef;
  links(context: Context): readonly ArtifactLinkRef[];
  project(ref: ArtifactRef, context: Context): Promise<Item>;
}

function spreadsheetSource({ file }: SpreadsheetLibrarySource) {
  const format = sheetFormat({ name: file.name, mime: file.mimeType });
  if (!format) throw new OfficeError('bad-format', 'Choose a CSV or XLSX file from the Library.');
  return { bytes: file.bytes, format };
}

export function createSpreadsheetLibrary<Context, Item>(library: SpreadsheetLibraryHost<Context, Item>, sheets: Sheets) {
  const publish = async (file: OfficeFile, match: RevisionMatch<SourceRef>, context: Context) => {
    const artifact = await library.artifacts.save({ ref: library.destination(context), file, links: library.links(context),
      ifMatch: { source: match, destination: null } });
    return library.project(artifact.ref, context);
  };
  return {
    load: async (reference: string, context: Context) => {
      const source = await library.read(reference, context);
      return { ...spreadsheetSource(source), match: source.match };
    },
    open: async (reference: string, context: Context) => {
      const source = spreadsheetSource(await library.read(reference, context));
      return { format: source.format, worksheets: await sheets.open(source) };
    },
    saveCopy: async (reference: string, edits: SheetEdit[], context: Context) => {
      const source = await library.read(reference, context);
      const original = spreadsheetSource(source);
      const bytes = await sheets.save({ ...original, edits });
      const name = source.file.name.replace(/\.(csv|xlsx)$/iu, '').slice(0, 210);
      return publish({ name: `${name} (copy).${original.format}`, mimeType: source.file.mimeType, bytes }, source.match, context);
    },
    saveResult: ({ name, bytes, match }: { name: string; bytes: Uint8Array; match: RevisionMatch<SourceRef> }, context: Context) =>
      publish({ name, bytes, mimeType: 'text/csv' }, match, context),
  };
}
