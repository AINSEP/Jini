import { OfficeError } from '../core/errors.js';
import type { OfficeFile } from '../export.js';
import { updateLiveDocument, type LiveDocRequest, type LiveDocSnapshot } from './live.js';
import { readDocument } from './patches.js';
import type { DocExport, DocPort, DocSnapshot, DocumentPatch, EditorTarget } from './types.js';

type WireTarget = { id?: string; officeId?: string; node?: string; revision?: number };
type WireFile = { libraryId: string; name: string; reference: string; path: string };
type EditId = 'doc.insert' | 'doc.replace_section' | 'doc.rewrite_selection' | 'doc.replace_text' | 'doc.format';

export interface DocCommandHost {
  docs: DocPort;
  resolve(input: WireTarget): EditorTarget | Promise<EditorTarget>;
  live?(target: EditorTarget): LiveDocRequest | undefined;
  ownsDraft?(target: EditorTarget, snapshot: LiveDocSnapshot): boolean;
  publish(files: readonly OfficeFile[], source: { target: EditorTarget; expectedRevision: number }, signal: AbortSignal): Promise<WireFile[]>;
}

const pendingError = () => new OfficeError('invalid-data', 'The owner must review pending suggestions in the editor.');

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
  if (!saved) throw changed();
  return saved.storedRevision;
}

function checkRevision(expected: number | undefined, stored: number, live = stored) {
  if (expected !== undefined && expected !== stored && expected !== live) throw changed();
}

function editResult(snapshot: DocSnapshot) {
  return { ...replyTarget(snapshot.target), revision: snapshot.revision, pending: snapshot.pending, undoable: snapshot.canUndo };
}

export function createDocCommands(host: DocCommandHost) {
  async function open(input: WireTarget) {
    if (input.officeId && input.node) throw new OfficeError('invalid-data', 'Choose either an Office ID or an embedded editor node.');
    if (input.officeId && input.id && input.officeId !== input.id) throw new OfficeError('invalid-data', 'Use matching id and officeId values.');
    return host.docs.open(await host.resolve(input));
  }

  async function read(input: WireTarget, signal: AbortSignal) {
    const snapshot = await open(input);
    const active = await liveSnapshot(host, snapshot, signal);
    const draft = active?.draft;
    const { selection, ...contents } = readDocument({ ...snapshot, html: draft?.html ?? snapshot.html }, draft?.selection);
    return { ...editResult(snapshot), ...contents, title: snapshot.title, selection,
      revision: draft?.revision ?? snapshot.revision, savedRevision: snapshot.acceptedRevision,
      unsaved: draft?.dirty ?? false };
  }

  async function edit(id: EditId, input: WireTarget & Record<string, unknown> & { revision: number }, signal: AbortSignal) {
    const { id: _id, officeId: _officeId, node: _node, revision, ...fields } = input;
    const patch = { ...fields, op: id } as DocumentPatch;
    const snapshot = await open(input);
    const target = snapshot.target;
    const active = await liveSnapshot(host, snapshot, signal);
    if (active) {
      const next = await updateLiveDocument({ request: active.live, address: target, revision, storedRevision: snapshot.revision, patch, signal });
      return { ...replyTarget(target), revision: next.revision, savedRevision: next.storedRevision, pending: 0, undoable: true, unsaved: next.dirty };
    }
    return editResult(await host.docs.edit({ ...target, expectedRevision: revision, patch, suggestion: true }));
  }

  async function undo(input: WireTarget & { revision: number }) {
    const snapshot = await open(input);
    return editResult(await host.docs.undo({ ...snapshot.target, expectedRevision: input.revision }));
  }

  async function savedRevision(snapshot: DocSnapshot, input: WireTarget, signal: AbortSignal, exporting: boolean) {
    if (snapshot.pending) throw pendingError();
    const active = await liveSnapshot(host, snapshot, signal);
    checkRevision(input.revision, snapshot.revision, active?.draft.revision);
    if (!active?.draft.dirty) return snapshot.revision;
    if (exporting && !host.ownsDraft?.(snapshot.target, active.draft)) {
      throw new OfficeError('invalid-data', 'Save the document in the editor before exporting.');
    }
    return saveLive({ ...active, snapshot, signal });
  }

  async function save(input: WireTarget, signal: AbortSignal) {
    const snapshot = await open(input);
    const revision = await savedRevision(snapshot, input, signal, false);
    const saved = await host.docs.save({ ...snapshot.target, expectedRevision: revision });
    return { ...replyTarget(saved.target), revision: saved.revision, saved: true, pending: 0, title: saved.title };
  }

  async function exportDocument(input: WireTarget & ({ format: DocExport['format'] } | { formats: DocExport['format'][] }), signal: AbortSignal) {
    const snapshot = await open(input);
    const expectedRevision = await savedRevision(snapshot, input, signal, true);
    const target = snapshot.target;
    const formats = 'format' in input ? [input.format] : [...new Set(input.formats)];
    const output = await Promise.all(formats.map(format => host.docs.export({ ...target, expectedRevision, format })));
    signal.throwIfAborted();
    const files = await host.publish(output, { target, expectedRevision }, signal);
    return { revision: expectedRevision, files, pendingSuggestions: 0 };
  }

  return { read, edit, undo, save, export: exportDocument };
}
