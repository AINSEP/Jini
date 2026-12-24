import { CommandRefusal } from './command.js';
import { statSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { jsonOutput, command, revisionBinding } from './command.js';
import type { CommandCaller, DesktopRegistry } from './command.js';
import { pdfFileIdPattern } from '../workspace.js';
import type { PdfCatalog } from '../core/pdf-catalog.js';
import type { RequirePdf } from './command-ports.js';
import { checkPdfBytes, requirePdfEntry, type PdfToolLibrary } from '../core/pdf-library.js';
import { pdfFileInput } from './schemas.js';

type Ports = {
  registry: DesktopRegistry; library: PdfToolLibrary; catalog: PdfCatalog; canAccess: (id: string, caller: CommandCaller) => boolean;
  requireAccess: RequirePdf; show: (caller: CommandCaller, page: string) => void;
  maxPdfBytes?: number | undefined;
  readPdf: (input: { filePath: string }) => Promise<{ name: string; bytes: Uint8Array }>;
};

const listInput = z.strictObject({ query: z.string().max(240).optional().describe('Only PDFs whose name contains this text.') });
const openInput = z.strictObject({
  id: z.string().regex(new RegExp(`^(?:PDF:|LIB:|library:)?${pdfFileIdPattern}$`, 'u'),
    'Use a PDF library UUID or a PDF:, LIB:, or library: reference.')
    .transform((id) => id.replace(/^(?:PDF:|LIB:|library:)/u, '')),
});
const renameInput = pdfFileInput.extend({ name: z.string().trim().min(1).max(240).describe('The new file name. .pdf is added when missing.') });
const importInput = z.strictObject({
  path: z.string().min(2).max(4096).optional().describe('Absolute path of a .pdf file on this computer. The user approves each path import.'),
  reference: z.string().regex(new RegExp(`^LIB:${pdfFileIdPattern}$`, 'u')).optional()
    .describe('A PDF attached to this chat, as its LIB:<uuid> reference.'),
}).refine(({ path: file, reference }) => Boolean(file) !== Boolean(reference), { message: 'Give either path or reference.' });

/** The PDFs page route. A record route opens the viewer with signing for that PDF. */
export const pdfPageRoute = (id?: string) => id ? `pdfs/${id}` : 'pdfs';

export function registerPdfPageCommands({ registry, library, catalog, canAccess, requireAccess, show, readPdf, maxPdfBytes }: Ports) {
  registry.register(command({ output: jsonOutput,
    id: 'pdf.list', input: listInput, risk: 'read',
    description: 'List PDFs on the Office › PDFs page with page counts, dates, and signing progress.\nUse when: finding available PDFs, their UUIDs, page counts, or how many signing fields are placed/pending.\nDon\'t use when: searching non-PDF files across Folders (use files.locate or files.search) or inspecting AcroForm fields inside one PDF (use pdf.inspect).\nArguments: optional `query` (substring matched against PDF file name, max 240 chars).\nReturns: array of PDF catalog summaries (each includes `id`, page count, dates, and signing progress) filtered to PDFs visible to the caller (open, shared, chat-attached, or chat-created).\nSide effects: none (read-only).\nFails when: CommandRefusal(\'INPUT\') if query exceeds 240 chars or unexpected fields are passed.\nKeywords: list pdfs, find pdf, pdf signing progress. Example requests: "what PDFs do I have available?"; "find the lease PDF and check its signing status".',
    apply: ({ query }, caller) => catalog.list({ query, include: ({ id }) => canAccess(id, caller) }),
  }));
  registry.register(command({ output: jsonOutput,
    id: 'pdf.open', input: openInput, risk: 'local-reversible',
    description: 'Open a shared or chat-approved PDF in the Office › PDFs viewer.\nUse when: showing a specific PDF (or newly signed copy) to the user in the PDFs page viewer.\nDon\'t use when: opening a non-PDF file or folder (use files.open), entering guided manual signing (use pdf.start_signing), or reading signing fields without navigating (use pdf.signing_state).\nArguments: `id` accepts a PDF library UUID or a `PDF:`, `LIB:`, or `library:` prefixed UUID.\nReturns: `{ opened }` containing the catalog description of the opened PDF.\nSide effects: navigates the UI to `pdfs/<id>`; does not modify the PDF or its signing draft.\nFails when: CommandRefusal(\'INPUT\') if id does not match a UUID/reference; ToolInputError if the PDF does not exist or is not shared/accessible in this chat; CommandRefusal(\'BUSY\') during undo.\nKeywords: open pdf, view pdf, show signed pdf. Example requests: "open the signed copy of my NDA"; "show that lease PDF in the viewer".',
    apply: async ({ id }, caller) => {
      await requireAccess(id, caller);
      const entry = await requirePdfEntry(library, id);
      show(caller, pdfPageRoute(id));
      return { opened: await catalog.describe(entry) };
    },
  }));
  registry.register(command({ output: jsonOutput,
    id: 'pdf.rename', input: renameInput, risk: 'local-reversible',
    description: 'Rename an accessible PDF in the PDF Library.\nUse when: the user asks to rename a PDF by its PDF library UUID (`.pdf` is appended automatically if omitted).\nDon\'t use when: renaming a non-PDF file, doc, sheet, deck, or folder (use files.rename or files.folder.rename).\nArguments: `id` is the PDF library UUID from pdf.list; `name` is the new file name (1–240 chars).\nReturns: the updated PDF library entry from library.rename.\nSide effects: updates the PDF\'s stored filename in Library; does not modify PDF bytes or signing drafts.\nFails when: CommandRefusal(\'INPUT\') if id or name fails validation; ToolInputError if the PDF is not accessible to the caller; CommandRefusal(\'BUSY\') during undo.\nKeywords: rename pdf, change pdf filename, edit pdf name. Example requests: "rename this PDF to Signed Lease 2026"; "change the name of that W-9 PDF".',
    apply: async ({ id, name }, caller) => {
      await requireAccess(id, caller);
      // Checked again inside the write: the library awaits this, or refuses a check it cannot wait for.
      return library.rename({ id, name, authorize: () => requireAccess(id, caller) });
    },
  }));
  registerPdfImport({ registry, library, catalog, readPdf, requireAccess, maxPdfBytes });
}

function fileIdentity(file: string | undefined): string {
  const stat = file ? statSync(file, { bigint: true, throwIfNoEntry: false }) : undefined;
  return JSON.stringify(stat ? [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].map(String) : null);
}

function registerPdfImport({ registry, library, catalog, readPdf, requireAccess, maxPdfBytes }: Pick<Ports, 'registry' | 'library' | 'catalog' | 'readPdf' | 'maxPdfBytes'> & {
  requireAccess: RequirePdf;
}) {
  registry.register(command({ output: jsonOutput,
    id: 'pdf.import', input: importInput, risk: 'local-reversible',
    riskFor: ({ path: file }, caller) => file && caller.actor !== 'user' ? 'external' : 'local-reversible',
    // The approval covers one file as it is now, not whatever is at the path when the import runs.
    approvalBinding: revisionBinding('1', 'pdf.import', importInput, ({ path: file }) => fileIdentity(file)),
    approval: ({ path: file }) => ({ title: 'Import a PDF', confirmLabel: 'Import PDF',
      detail: `Import ${file ?? 'this PDF'} into Office › PDFs and share it with the assistant.` }),
    description: 'Import a PDF onto the Office › PDFs page from a local `.pdf` file path or verify a chat `LIB:` attachment.\nUse when: bringing a user-specified `.pdf` file on disk into Office › PDFs, or confirming a chat-attached PDF is listed.\nDon\'t use when: importing non-PDF files (use files.import) or opening the native file picker dialog (use pdf.pick).\nArguments: provide exactly one of `path` (absolute path to a `.pdf` file on this computer) or `reference` (`LIB:<uuid>` chat attachment).\nReturns: `{ imported, note? }` with the PDF catalog description (and a note if the chat attachment was already listed).\nSide effects: for `path`, copies the PDF into Library, links it to the current chat, and shares it with the assistant (external risk with owner approval for agent callers); for `reference`, read-only verification. Does not modify the file on disk.\nFails when: CommandRefusal(\'INPUT\') if neither or both of path/reference are supplied, or path is not an absolute `.pdf` path; ToolInputError if reference is not accessible; PdfImportIncomplete if Library creation yields no entry; CommandApprovalError if declined/cancelled; CommandRefusal(\'CHANGED\') if the disk file changed before apply; CommandRefusal(\'BUSY\') during undo.\nKeywords: import pdf, add pdf from computer, upload pdf file. Example requests: "import /Users/me/Downloads/contract.pdf into PDFs"; "add this attached PDF to the PDFs page".',
    apply: async ({ path: file, reference }, caller) => {
      if (reference) {
        const id = reference.slice(4);
        await requireAccess(id, caller);
        return { imported: await catalog.describe(await requirePdfEntry(library, id)), note: 'This attachment is already listed on the PDFs page.' };
      }
      if (!file || !path.isAbsolute(file) || !/\.pdf$/iu.test(file)) throw new CommandRefusal('INPUT', 'Give an absolute path to a .pdf file.');
      const chatId = caller.chatScope?.libraryChatId;
      const imported = await readPdf({ filePath: file });
      checkPdfBytes(imported.bytes.byteLength, maxPdfBytes);
      const [entry] = await library.add({ files: [imported], status: 'local',
        link: chatId ? { kind: 'chat', targetId: chatId } : undefined });
      if (!entry) throw new CommandRefusal('UNAVAILABLE', 'The PDF import did not create a Library item.');
      if (caller.actor !== 'user') await library.share({ id: entry.id, shared: true });
      return { imported: await catalog.describe(await library.entry({ id: entry.id }) ?? entry) };
    },
  }));
}
