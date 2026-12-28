import { defineTool, type ToolPolicy, type ToolRegistry } from '@jini-ai/core';
import { z } from 'zod';
import { OfficeError } from '../core/errors.js';
import type { OfficeFile } from '../export.js';
import { updateLiveDocument, type LiveDocRequest, type LiveDocSnapshot } from './live.js';
import { checkDocumentImage } from './asset-ref.js';
import { patchDocument, readDocument, readFormatting } from './patches.js';
import type { DocExport, DocPort, DocSelection, DocSnapshot, DocumentPatch, EditorTarget } from './types.js';

type WireTarget = { id?: string | undefined; officeId?: string | undefined; node?: string | undefined; revision?: number };
type WireFile = { libraryId: string; name: string; reference: string; path: string };
const httpsImageSource = z.string().trim().max(2048).regex(/^[Hh][Tt][Tt][Pp][Ss]:\/\//u).pipe(z.url({ protocol: /^https$/u }));
const insertImageInput = z.strictObject({
  source: z.union([z.string().trim().min(1).max(512), httpsImageSource]),
  revision: z.number().int().positive(),
  id: z.string().min(1).optional(), officeId: z.string().min(1).optional(), node: z.string().min(1).optional(),
  afterSection: z.union([z.string().trim().min(1).max(300), z.number().int().nonnegative()]).optional(),
  alt: z.string().max(500).optional(),
});
type ImageInput = z.input<typeof insertImageInput>;
// Reject conflicting locations before asking the host to open the source.
const registeredImageInput = insertImageInput.omit({ afterSection: true }).extend({
  source: httpsImageSource,
  placement: z.enum(['top', 'after_section', 'append']).default('top'),
  afterSection: z.number().int().positive().optional(),
}).refine(({ placement, afterSection }) => (placement === 'after_section') === (afterSection !== undefined), {
  path: ['afterSection'], message: 'Supply a numbered section only when placement is after_section.',
});
type EditId = 'doc.insert' | 'doc.replace_section' | 'doc.rewrite_selection' | 'doc.replace_text' | 'doc.format' | 'doc.page'
  | 'doc.insert_element' | 'doc.remove_element' | 'doc.edit_table' | 'doc.move_section';

export interface DocCommandHost {
  docs: DocPort;
  /** Resolve a picture already granted to this caller. The host owns access checks and byte retrieval. */
  readImage?(input: { source: string; target: EditorTarget; signal: AbortSignal }): Promise<Uint8Array>;
  suggestAgentEdits?: boolean;
  resolve(input: WireTarget): EditorTarget | Promise<EditorTarget>;
  live?(target: EditorTarget): LiveDocRequest | undefined;
  selection?(target: EditorTarget, revision: number): DocSelection | undefined;
  describe?(target: EditorTarget): { route?: string };
  recordInverse?(undo: () => Promise<DocSnapshot>): void;
  recordDraft?(target: EditorTarget, before: LiveDocSnapshot, after: LiveDocSnapshot): void;
  /** Whether the unsaved text in the open editor is the caller's to save. Without it, save and export save whatever the editor holds. */
  ownsDraft?(target: EditorTarget, snapshot: LiveDocSnapshot): boolean;
  publish(files: readonly OfficeFile[], source: { target: EditorTarget; expectedRevision: number }, signal: AbortSignal): Promise<WireFile[]>;
}

function changed() {
  return new OfficeError('stale-revision', 'The document changed. Read the current revision and retry.');
}

function replyTarget({ ref, node }: EditorTarget) {
  return node ? { id: ref, node } : { id: ref, officeId: ref };
}

async function liveSnapshot(host: DocCommandHost, snapshot: DocSnapshot, signal: AbortSignal) {
  // An owner-visible pending snapshot remains the source of truth during review.
  if (snapshot.pending) return;
  const live = host.live?.(snapshot.target);
  if (!live) return;
  const draft = await live({ type: 'read', address: snapshot.target }, signal);
  if (!draft || draft.storedRevision !== snapshot.revision) throw changed();
  return { live, draft };
}

async function saveLive(input: {
  live: LiveDocRequest;
  snapshot: DocSnapshot;
  draft: LiveDocSnapshot;
  signal: AbortSignal;
}) {
  const { live, snapshot, draft, signal } = input;
  const saved = await live({
    type: 'save', address: snapshot.target, storedRevision: snapshot.revision, revision: draft.revision,
  }, signal);
  // A save response with newer unsaved edits has not settled the active draft.
  if (!saved || saved.dirty) throw changed();
  return saved.storedRevision;
}

function checkRevision(expected: number | undefined, stored: number, live = stored) {
  if (expected !== undefined && expected !== stored && expected !== live) throw changed();
}

function suggestionStatus(pending: number) {
  // The wire message is present only for saved suggestions awaiting review.
  return pending ? { pending, message: 'Suggestions are available to review in the editor.' } : { pending };
}

function editResult(snapshot: DocSnapshot) {
  return { ...replyTarget(snapshot.target), revision: snapshot.revision, ...suggestionStatus(snapshot.pending), undoable: snapshot.canUndo };
}

function formattingOf(html: string, { formatting, section }: { formatting?: boolean; section?: number }) {
  return formatting ? readFormatting({ kind: 'Document', html }, section) : {};
}

/** Name what the applied rewrite could not keep, so the caller can restore it or tell the user. */
function lostFormatting(html: string, patch: DocumentPatch, selection?: DocSelection) {
  if (patch.op !== 'doc.replace_section' && patch.op !== 'doc.rewrite_selection') return {};
  // Without the selection a rewrite cannot be replayed to see what it removed.
  if (patch.op === 'doc.rewrite_selection' && !selection) return {};
  const lost: string[] = [];
  patchDocument({ kind: 'Document', html }, patch, selection, item => lost.push(item));
  const listed = [...new Set(lost)];
  if (!listed.length) return {};
  return { formattingLost: listed.slice(0, 30), ...(listed.length > 30 && { formattingLostMore: listed.length - 30 }) };
}

async function savedRevision(host: DocCommandHost, snapshot: DocSnapshot, input: WireTarget, signal: AbortSignal) {
  const active = await liveSnapshot(host, snapshot, signal);
  checkRevision(input.revision, snapshot.revision, active?.draft.revision);
  if (!active?.draft.dirty) return snapshot.revision;
  if (host.ownsDraft && !host.ownsDraft(snapshot.target, active.draft)) {
    throw new OfficeError('stale-revision', 'The document has unsaved changes. Save them in the editor, then retry.');
  }
  return saveLive({ ...active, snapshot, signal });
}

export function createDocCommands(host: DocCommandHost) {
  async function open(input: WireTarget) {
    if (input.officeId && input.node) throw new OfficeError('invalid-data', 'Choose either an Office ID or an embedded editor node.');
    if (input.officeId && input.id && input.officeId !== input.id) throw new OfficeError('invalid-data', 'Use matching id and officeId values.');
    return host.docs.open(await host.resolve(input));
  }

  async function read(input: WireTarget & { formatting?: boolean; section?: number }, signal: AbortSignal) {
    const snapshot = await open(input);
    const active = await liveSnapshot(host, snapshot, signal);
    const target = replyTarget(snapshot.target);
    const draft = active?.draft;
    if (draft) return { ...target, revision: draft.revision, savedRevision: draft.storedRevision, unsaved: draft.dirty, pending: 0,
      ...readDocument({ kind: 'Document', html: draft.html }, draft.selection), ...formattingOf(draft.html, input) };
    const selection = host.selection?.(snapshot.target, snapshot.revision);
    return { ...target, revision: snapshot.revision, savedRevision: snapshot.revision,
      ...suggestionStatus(snapshot.pending), ...readDocument(snapshot, selection), ...formattingOf(snapshot.html, input) };
  }

  async function applyPatch(snapshot: DocSnapshot, revision: number, patch: DocumentPatch, signal: AbortSignal) {
    signal.throwIfAborted();
    const target = snapshot.target;
    const active = await liveSnapshot(host, snapshot, signal);
    if (active) {
      const next = await updateLiveDocument({ request: active.live, address: target, revision, storedRevision: snapshot.revision, patch, signal });
      host.recordDraft?.(target, active.draft, next);
      return { ...replyTarget(target), revision: next.revision, savedRevision: next.storedRevision, pending: 0, undoable: true, unsaved: next.dirty,
        ...lostFormatting(active.draft.html, patch, active.draft.selection) };
    }
    const next = await host.docs.edit({ ...target, expectedRevision: revision, patch, suggestion: host.suggestAgentEdits === true });
    // The command registry inverse is separate from the editor's undo control.
    if (next.revision !== revision) host.recordInverse?.(() => host.docs.undo({ ...target, expectedRevision: next.revision }));
    return { ...editResult(next), ...lostFormatting(snapshot.html, patch, host.selection?.(target, snapshot.revision)) };
  }

  async function edit(id: EditId, input: WireTarget & Record<string, unknown> & { revision: number }, signal: AbortSignal) {
    const { id: _id, officeId: _officeId, node: _node, revision, ...fields } = input;
    return applyPatch(await open(input), revision, { ...fields, op: id } as DocumentPatch, signal);
  }

  async function insertImage(input: ImageInput, signal: AbortSignal) {
    const parsed = insertImageInput.safeParse(input);
    if (!parsed.success) throw new OfficeError('invalid-data', 'Choose an image source and the current document revision.');
    const { source, revision, alt, afterSection } = parsed.data;
    const snapshot = await open(input);
    signal.throwIfAborted();
    const bytes = await host.readImage!({ source, target: snapshot.target, signal });
    checkDocumentImage(bytes);
    const patch = { op: 'doc.insert_image' as const, bytes, ...(alt === undefined ? {} : { alt }),
      ...(afterSection === undefined ? {} : { afterSection }) };
    return applyPatch(snapshot, revision, patch, signal);
  }

  async function undo(input: WireTarget & { revision: number }, signal = new AbortController().signal) {
    signal.throwIfAborted();
    const snapshot = await open(input);
    // Saving first makes the current draft the latest edit and leaves the editor clean when undo publishes.
    const expectedRevision = await savedRevision(host, snapshot, input, signal);
    signal.throwIfAborted();
    return editResult(await host.docs.undo({ ...snapshot.target, expectedRevision }));
  }

  async function save(input: WireTarget, signal: AbortSignal) {
    const snapshot = await open(input);
    const expectedRevision = await savedRevision(host, snapshot, input, signal);
    const saved = await host.docs.save({ ...snapshot.target, expectedRevision });
    return { ...replyTarget(saved.target), revision: saved.revision, saved: true, pending: saved.pending,
      title: saved.title, ...host.describe?.(saved.target) };
  }

  async function exportDocument(input: WireTarget & ({ format: DocExport['format'] } | { formats: DocExport['format'][] }), signal: AbortSignal) {
    const snapshot = await open(input);
    const expectedRevision = await savedRevision(host, snapshot, input, signal);
    const target = snapshot.target;
    const formats = 'format' in input ? [input.format] : [...new Set(input.formats)];
    const output = await Promise.all(formats.map(format => host.docs.export({ ...target, expectedRevision, format })));
    signal.throwIfAborted();
    const files = await host.publish(output, { target, expectedRevision }, signal);
    return { revision: expectedRevision, files, pendingSuggestions: snapshot.pending };
  }

  return { read, edit, undo, save, export: exportDocument, ...(host.readImage && { insertImage }) };
}

/** Install the optional image command without adding it to hosts that cannot open picture references. */
export function registerDocImageCommand({ host, registry, policy }: { host: DocCommandHost; registry: ToolRegistry; policy: ToolPolicy }) {
  const { insertImage } = createDocCommands(host);
  if (!insertImage) return;
  // Advertise the URL length and keep defaulted placement optional for callers.
  const inputSchema = z.toJSONSchema(registeredImageInput, { io: 'input' });
  registry.register({
    policy,
    descriptor: defineTool({
      id: 'doc.insert_image', purpose: 'Insert an image into a document.',
      description: `Insert a granted PNG, JPEG, GIF, or WebP image at a chosen location in a document.
Use when: a picture the user shared or the host granted belongs in a Word-style document.
Don't use when: you are adding or changing text; use doc.insert or doc.replace_section.
Arguments: source is the granted HTTPS image URL (up to 2048 characters); revision is the number from doc.read; id, officeId or node choose the document; alt is the alternate text. placement is top (default), after_section, or append. With after_section, set afterSection to the positive section number from doc.read.
Returns: the document address and new revision, with unsaved while it is open in the editor, or the number of pending suggestions and whether it can be undone.
Side effects: changes the document, or records a suggestion for review when the host asks for that; an open editor holds the change as an unsaved draft.
Fails when: the URL is invalid or cannot be read, the file is not one of those image types or is larger than 10 MB, the placement is invalid, or the revision is out of date.`,
      inputSchema, readOnly: false,
    }),
    invocationSchema: inputSchema,
    handler: ({ input, signal }) => {
      const { placement, afterSection, ...image } = registeredImageInput.parse(input);
      return insertImage({ ...image, afterSection: placement === 'top' ? 0 : afterSection }, signal);
    },
  });
}
