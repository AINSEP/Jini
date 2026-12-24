import { CommandRefusal } from '../command-errors.js';
import { requireImmediateCheck } from '../deferred.js';
import type { LibraryItem, LibraryLink } from './library-ports.js';
import { defaultPdfBytes, type PdfLibraryEntry } from '../workspace.js';
import type { DocumentLibrary } from './library-ports.js';

export type PdfLibraryFile = PdfLibraryEntry & { bytes: Uint8Array };
export const pdfMime = 'application/pdf';
export const pdfDraftSource = 'pdf-draft';
export const pdfSignedSource = 'pdf-signed';
type NewFile = Pick<PdfLibraryFile, 'name' | 'bytes'>;

function pdfEntry({ id, name, shared, source, created, size }: LibraryItem): PdfLibraryEntry {
  const status = shared ? 'shared' : source === pdfDraftSource ? 'draft' : 'local';
  return { id, name, status, created, size, ...(source === pdfSignedSource ? { signed: true } : {}) };
}

/** Keeps a `.pdf` extension on renamed PDFs so exports and downloads still open as PDFs. */
export function pdfFileName({ name }: { name: string }) {
  const trimmed = name.trim();
  return /\.pdf$/iu.test(trimmed) ? trimmed : `${trimmed}.pdf`;
}

function listPdfs({ library }: { library: Pick<DocumentLibrary, 'list'> }) {
  const entries: PdfLibraryEntry[] = [];
  let offset = 0;
  for (;;) {
    const { items, more } = library.list({ mime: pdfMime, offset, limit: 200 });
    entries.push(...items.map(pdfEntry));
    if (!more) return entries;
    offset += items.length;
  }
}

export function checkPdfBytes(bytes: number, maxPdfBytes = defaultPdfBytes) {
  if (bytes > maxPdfBytes) throw new CommandRefusal('INPUT', 'The PDF is larger than the allowed file size.');
}

export function createPdfLibrary({ library, maxPdfBytes = defaultPdfBytes }: { library: DocumentLibrary; maxPdfBytes?: number }) {
  const get = ({ id }: { id: string }) => {
    const item = library.get({ id });
    return item?.mime === pdfMime ? item : undefined;
  };
  const inputFile = ({ name, bytes }: NewFile) => {
    checkPdfBytes(bytes.byteLength, maxPdfBytes);
    return {
      name, bytes,
      validate: ({ item }: { item: LibraryItem }) => {
        if (item.mime !== pdfMime) throw new CommandRefusal('INPUT', 'Choose a valid PDF document.');
      },
    };
  };
  return {
    entry: (input: { id: string }) => {
      const item = get(input);
      return item && pdfEntry(item);
    },
    digest: (id: string) => get({ id })?.sha256,
    addSigned: async ({ id, file, onInsert, link }: { id: string; file: NewFile; link?: LibraryLink | undefined; onInsert: (item: LibraryItem) => void }) =>
      pdfEntry(await library.save({ ...inputFile(file), id, source: pdfSignedSource, link }, onInsert)),
    list: () => listPdfs({ library }),
    read: async (input: { id: string }): Promise<PdfLibraryFile | undefined> => {
      const item = get(input);
      if (!item) return;
      checkPdfBytes(item.size, maxPdfBytes);
      const bytes = await library.read({ sha256: item.sha256, limit: item.size });
      if (bytes.length !== item.size) throw new CommandRefusal('UNAVAILABLE', 'The stored PDF bytes are unavailable.');
      return { ...pdfEntry(item), bytes };
    },
    share: (input: { id: string; shared: boolean }) => {
      if (!get(input)) throw new CommandRefusal('INPUT', 'PDF library item is unavailable.');
      return library.share(input);
    },
    isShared: (input: { id: string }) => get(input)?.shared === true,
    rename: async ({ id, name, authorize }: { id: string; name: string; authorize?: () => void }) => pdfEntry(await library.rename({
      id, name: pdfFileName({ name }),
      authorize: (item) => {
        if (item.mime !== pdfMime) throw new CommandRefusal('INPUT', 'PDF library item is unavailable.');
        requireImmediateCheck(authorize?.());
      },
    })),
    add: async ({ files: incoming, status, link }: { files: readonly NewFile[]; status: 'local' | 'draft'; link?: LibraryLink | undefined }) => {
      const source = status === 'draft' ? pdfDraftSource : 'import';
      const items = await library.saveBatch(incoming.map((file) => ({ ...inputFile(file), source, link })));
      return items.map(pdfEntry);
    },
  };
}

export type PdfLibrary = ReturnType<typeof createPdfLibrary>;

/**
 * What the PDF commands read and write. `PdfLibrary` is one; a host with an asynchronous database can write its own.
 * An asynchronous `rename` must await `authorize` inside the write and leave the name unchanged when it rejects.
 */
export type PdfToolLibrary = Pick<PdfLibrary, 'read' | 'add' | 'share'> & {
  entry(input: { id: string }): PdfLibraryEntry | undefined | Promise<PdfLibraryEntry | undefined>;
  list(): PdfLibraryEntry[] | Promise<PdfLibraryEntry[]>;
  rename(input: { id: string; name: string; authorize?: () => void | Promise<void> }): Promise<PdfLibraryEntry>;
};

export async function requirePdfEntry(library: Pick<PdfToolLibrary, 'entry'>, id: string) {
  const entry = await library.entry({ id });
  if (!entry) throw new CommandRefusal('INPUT', 'The PDF is unavailable in this session.');
  return entry;
}
