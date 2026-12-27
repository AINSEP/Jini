import { CommandRefusal } from './command.js';
import { isPending } from '../deferred.js';
import { jsonOutput, command, nativeOutput } from './command.js';
import { type CommandCaller, type DesktopRegistry } from './command.js';
import type { PdfApi } from '../index.js';
import type { PdfAssetRequest } from '../index.js';
import { z } from 'zod';
import { adoptSignature, updateSigning } from './signing-schemas.js';
import type { AsyncPdfSigningService, PdfSigningService } from '../core/pdf-signing-service.js';
import { type PdfBridge } from '../workspace.js';
import { pdfEdits, pdfFileInput } from './schemas.js';
import type { PdfToolLibrary } from '../core/pdf-library.js';
import { checkPdfBytes } from '../core/pdf-library.js';
import { createPdfCatalog } from '../core/pdf-catalog.js';
import { registerPdfPageCommands } from './page-commands.js';
import type { DocumentFailure } from '../core/library-ports.js';
import { registerSigningCommands } from './signing-commands.js';
import { registerPdfViewCommands } from './view-commands.js';
import { registerPdfArrangeCommands } from './arrange-commands.js';
import type { PdfPageReader } from '../core/pdf-page-reader.js';

export interface PdfCommandPorts {
  /** Renders pages and reads scans with OCR; omit to leave out page images and OCR search. */
  pageReader?: PdfPageReader;
  registry: DesktopRegistry;
  library: PdfToolLibrary;
  api: PdfApi;
  /** Register one set of commands for each signing scope: viewer state and signature requests are kept per set. */
  signing: PdfSigningService | AsyncPdfSigningService;
  maxPdfBytes?: number | undefined;
  maxPageCountBytes?: number | undefined;
  /** Caps the text pdf.find_text returns, for agents and people. Unset keeps the 32,000 character agent cut. */
  maxFindTextChars?: number | undefined;
  /** Deadline in milliseconds for the chat choice and viewer prompt in pdf.create_signature. Omit to wait without a deadline. */
  signaturePromptTimeoutMs?: number | undefined;
  importPdfs: () => Promise<{ name: string; bytes: Uint8Array }[]>;
  exportPdf: (input: { name: string; bytes: Uint8Array }) => Promise<boolean>;
  loadAsset: (input: PdfAssetRequest) => Promise<Uint8Array>;
  readPdf: (input: { filePath: string }) => Promise<{ name: string; bytes: Uint8Array }>;
  /** The whole Library, for chat-linked drafts and attachments. */
  canAccess(id: string, caller: CommandCaller): boolean;
  report?: DocumentFailure;
  invokeAsUser: (id: string, input: unknown) => Promise<unknown>;
  navigate?: (page: string) => void;
  changed: () => void;
  sheetHeight?: { read(): number | undefined; write(height: number): void };
}

function pdfMethods({ library, api, importPdfs, exportPdf, loadAsset, maxPdfBytes }: PdfCommandPorts): Pick<PdfBridge, 'import' | 'read' | 'share' | 'preview' | 'save' | 'loadAsset'> {
  const file = async ({ id }: { id: string }) => {
    const entry = await library.read({ id });
    if (!entry) throw new CommandRefusal('INPUT', 'PDF library item is unavailable.');
    checkPdfBytes(entry.bytes.byteLength, maxPdfBytes);
    return entry;
  };
  const preview: PdfBridge['preview'] = async ({ id, values }) => {
    const { bytes } = await file({ id });
    return values && Object.keys(values).length ? api.fillForm({ bytes, values }) : { kind: 'ok', value: bytes };
  };
  return {
    import: async () => {
      const files = await importPdfs();
      for (const file of files) checkPdfBytes(file.bytes.byteLength, maxPdfBytes);
      return library.add({ files, status: 'local' });
    },
    read: async ({ id }) => {
      const { bytes, signed } = await file({ id });
      return { bytes, inspection: await api.inspect({ bytes }), electronicSigned: signed };
    },
    share: async (input) => library.share(input),
    preview,
    save: async (input) => {
      const { name, signed } = await file(input);
      const result = await preview(input);
      if (result.kind !== 'ok') return result;
      const saved = await exportPdf({ name: signed ? name : `${name.replace(/\.pdf$/iu, '')}-copy.pdf`, bytes: result.value });
      return { kind: 'ok', value: { saved } };
    },
    loadAsset,
  };
}

export function registerPdfCommands(ports: PdfCommandPorts) {
  const methods = pdfMethods(ports);

  const empty = z.strictObject({});
  const { registry } = ports;
  const catalog = createPdfCatalog({ library: ports.library, api: ports.api, signing: ports.signing, report: ports.report, maxPageCountBytes: ports.maxPageCountBytes });
  // Stays synchronous over a synchronous library, so checks made inside a write still take effect there.
  const requireAccess = (id: string, caller: CommandCaller) => {
    const allow = (entry: unknown) => {
      if (!entry || !ports.canAccess(id, caller)) throw new CommandRefusal('INPUT', 'The PDF is unavailable in this session.');
    };
    const entry = ports.library.entry({ id });
    return isPending(entry) ? entry.then(allow) : allow(entry);
  };
  const show = (caller: CommandCaller, page: string) => {
    if (caller.chatScope?.openPage) caller.chatScope.openPage(page);
    else ports.navigate?.(page);
  };
  const commandPorts = { ...ports, requireAccess, show };
  registerPdfPageCommands({ ...commandPorts, catalog });
  registerSigningCommands(commandPorts);
  registerPdfViewCommands(commandPorts);
  registerPdfArrangeCommands(commandPorts);
  registry.register(command({ output: jsonOutput, id: 'pdf.share', description: 'Toggle whether a local PDF is shared with chat from the PDFs UI.\nUse when: the user clicks share/private on a PDF in the PDFs page UI.\nDon\'t use when: changing sharing from chat — use files.share instead (this command is uiOnly).\nArguments: id is the PDF library UUID; shared is true to share with chat or false to keep private.\nReturns: the updated PDF sharing record.\nSide effects: updates the PDF\'s shared flag in the PDF library; does not alter PDF bytes.\nFails when: CommandRefusal(\'HUMAN_REQUIRED\') when invoked by an agent, CommandRefusal(\'INPUT\') on invalid id/shared, CommandRefusal(\'BUSY\') during undo.\nKeywords: share pdf, pdf chat visibility, make pdf private. Example requests: "share this PDF with the assistant"; "stop sharing this PDF in chat".',
    input: pdfFileInput.extend({ shared: z.boolean() }), risk: 'local-reversible', uiOnly: true, apply: methods.share }));
  bindSigningCommands(ports);
  registry.register(command({ ...nativeOutput, id: 'pdf.pick', description: 'Open the native file picker so the user can import one or more PDFs into the PDFs library.\nUse when: the user chooses to pick local PDF files from disk in the PDFs UI.\nDon\'t use when: importing a PDF by known path or chat LIB: attachment from chat (use pdf.import) or picking non-PDF files (use library.pick).\nArguments: takes an empty object `{}`.\nReturns: array of newly added local PDF library entries.\nSide effects: copies selected PDFs into the PDF library with status "local"; does not modify original files on disk.\nFails when: CommandRefusal(\'INPUT\') on unexpected fields; CommandRefusal(\'BUSY\') during undo.\nKeywords: pick pdf, import pdf dialog, choose pdf files. Example requests: "pick PDFs from my computer"; "import a PDF using the file dialog".', input: empty, risk: 'bulk', apply: methods.import }));
  registry.register(command({ ...nativeOutput, id: 'pdf.readLocal', description: 'Read a local PDF\'s raw bytes, inspection metadata, and electronic-signature flag for the viewer.\nUse when: loading a PDF into the renderer\'s PDF viewer.\nDon\'t use when: inspecting form fields and metadata from chat (use pdf.inspect) or navigating the UI to open a PDF (use pdf.open).\nArguments: id is the PDF library UUID.\nReturns: `{ bytes, inspection, electronicSigned }`.\nSide effects: none (read-only).\nFails when: CommandRefusal(\'INPUT\') if id is invalid or the PDF library item is unavailable.\nKeywords: read local pdf, load pdf bytes, open pdf viewer data. Example requests: "load this PDF in the viewer"; "read the local PDF bytes and inspection".', input: pdfFileInput, risk: 'read', apply: methods.read }));
  registry.register(command({ ...nativeOutput, id: 'pdf.preview', description: 'Render preview bytes for a PDF with optional unsaved form-field values applied.\nUse when: previewing AcroForm edits inside the user\'s PDF viewer without saving a new draft.\nDon\'t use when: saving a filled PDF draft to the Library (use pdf.fill) or exporting to disk (use pdf.export).\nArguments: id is the PDF library UUID; optional values maps AcroForm field names to preview values.\nReturns: `{ kind: "ok", value: Uint8Array }` with preview PDF bytes, or a form-fill error result.\nSide effects: none (read-only; does not modify the stored PDF or create a draft).\nFails when: CommandRefusal(\'INPUT\') if id is unavailable or input validation fails.\nKeywords: preview pdf edits, preview filled form, render pdf changes. Example requests: "preview my form entries on this PDF"; "show what this PDF looks like with these values".', input: pdfEdits, risk: 'read', apply: methods.preview }));
  registry.register(command({ ...nativeOutput, id: 'pdf.export', description: 'Save a copy of a PDF (with optional form-field values) to a disk location chosen by the user.\nUse when: exporting or downloading a PDF from the PDF viewer to the user\'s filesystem.\nDon\'t use when: saving an agent-filled draft inside the app (use pdf.fill) or opening the PDF so the user can click Download (use pdf.open).\nArguments: id is the PDF library UUID; optional values applies form-field edits before saving (unsigned PDFs default to `<name>-copy.pdf`).\nReturns: `{ kind: "ok", value: { saved } }` (boolean) or a form-fill error result.\nSide effects: writes a PDF copy to a user-selected disk path (humanStep "human-decision"); does not modify the stored PDF.\nFails when: CommandRefusal(\'INPUT\') if the PDF is unavailable or input validation fails, CommandRefusal(\'HUMAN_REQUIRED\') when invoked by an agent, CommandRefusal(\'BUSY\') during undo.\nKeywords: export pdf, save pdf copy, download pdf. Example requests: "save a copy of this filled PDF to my computer"; "export this signed PDF".',
    input: pdfEdits, risk: 'local-reversible', humanStep: { reason: 'human-decision', hint: 'Use Download in the PDF viewer to choose where to save the PDF.', assistedBy: 'pdf.open' }, apply: methods.save }));
  registry.register(command({ ...nativeOutput, id: 'pdf.viewerAsset', description: 'Load a bundled PDF.js viewer runtime asset (cMap, standard font, or WASM binary).\nUse when: the PDF viewer requests a cMapUrl, standardFontDataUrl, or wasmUrl asset by filename.\nDon\'t use when: reading a user PDF document (use pdf.readLocal or pdf.extract).\nArguments: kind is `"cMapUrl" | "standardFontDataUrl" | "wasmUrl"`; filename is the asset filename (max 100 chars).\nReturns: `Uint8Array` containing the asset bytes.\nSide effects: none (read-only).\nFails when: CommandRefusal(\'INPUT\') if kind or filename fails validation.\nKeywords: pdf viewer asset, pdf font cmap, pdf wasm. Example requests: "load a PDF viewer font file"; "fetch a PDF.js cMap asset".',
    input: z.strictObject({ kind: z.enum(['cMapUrl', 'standardFontDataUrl', 'wasmUrl']), filename: z.string().max(100) }),
    risk: 'read', apply: methods.loadAsset }));
}

function bindSigningCommands({ signing, registry, invokeAsUser }: PdfCommandPorts) {
  registry.register(command({ ...nativeOutput, id: 'pdf.signingState', description: 'Read the local PDF signing draft and saved reusable signing appearance for the viewer.\nUse when: the renderer needs the raw signing state, draft fields, and saved signature appearance for a PDF.\nDon\'t use when: inspecting signing state from an agent chat turn with chat-access checks (use pdf.signing_state).\nArguments: id is the PDF library UUID.\nReturns: native signing state from signing.state({ id }) including draft and saved appearance.\nSide effects: none (read-only).\nFails when: CommandRefusal(\'INPUT\') if id is invalid or the PDF is unavailable.\nKeywords: pdf signing state, signature draft, saved signature appearance. Example requests: "load the signing draft for this PDF"; "check my saved signature appearance".',
    input: pdfFileInput, risk: 'read', apply: signing.state }));
  registry.register(command({ ...nativeOutput, id: 'pdf.signingEdit', description: 'Apply an interactive signing-draft change from the PDF viewer (add/edit/remove fields, set signer, or apply/clear signature mark).\nUse when: the user edits a signing draft or applies/clears a signing mark directly in the PDF signing workspace.\nDon\'t use when: placing or filling fields from chat — use pdf.add_fields, pdf.update_field, pdf.remove_field, pdf.set_signer, pdf.fill_fields, or pdf.start_signing instead.\nArguments: id is the PDF UUID, revision is the current draft revision, and change is the discriminated signing update payload.\nReturns: the updated signing draft.\nSide effects: mutates the PDF\'s signing draft (bulk risk, humanStep "human-signature"); does not finalize/flatten the signed PDF file.\nFails when: CommandRefusal(\'INPUT\') on invalid fields or stale revision; CommandRefusal(\'BUSY\') during undo.\nKeywords: edit signing draft, place signature mark, update pdf signature fields. Example requests: "apply my signature in the PDF viewer"; "update a field in the signing draft".',
    input: updateSigning, risk: 'bulk', humanStep: { reason: 'human-signature', hint: 'Open the PDF signing workspace to apply or clear the signing mark.', assistedBy: 'pdf.start_signing' }, apply: async ({ id, revision, change }) => {
      const target = { id, revision };
      switch (change.action) {
        case 'add':
          await invokeAsUser('pdf.add_fields', { ...target, fields: change.fields });
          break;
        case 'edit':
          await invokeAsUser('pdf.update_field', { ...target, fieldId: change.fieldId, changes: { ...change.field, dateFormat: change.field.dateFormat ?? null } });
          break;
        case 'remove':
          await invokeAsUser('pdf.remove_field', { ...target, fieldId: change.fieldId });
          break;
        case 'signer':
          await invokeAsUser('pdf.set_signer', { ...target, signer: change.signer });
          break;
        default:
          return signing.update({ ...target, change });
      }
      return (await signing.state({ id })).draft;
    } }));
  registry.register(command({ ...nativeOutput, id: 'pdf.signingAdopt', description: 'Save or remove the user\'s reusable signing appearance (drawn/typed signature or initials) in the PDF signing workspace.\nUse when: the user saves a new reusable signature style or removes an existing one during human signing.\nDon\'t use when: filling text/date fields or opening the signing workspace from chat — use pdf.start_signing instead.\nArguments: adoptSignature payload specifying the appearance to adopt or remove.\nReturns: the updated saved signing appearance state from signing.adopt.\nSide effects: stores or deletes the user\'s reusable signature appearance (bulk risk, humanStep "human-signature"); does not alter PDF files.\nFails when: CommandRefusal(\'INPUT\') on invalid appearance input; CommandRefusal(\'BUSY\') during undo.\nKeywords: save signature, adopt signature, remove saved signature. Example requests: "save my signature for future PDFs"; "delete my saved reusable signature".',
    input: adoptSignature, risk: 'bulk', humanStep: { reason: 'human-signature', hint: 'Save or remove your reusable signature in the PDF signing workspace.', assistedBy: 'pdf.start_signing' }, apply: signing.adopt }));
}
