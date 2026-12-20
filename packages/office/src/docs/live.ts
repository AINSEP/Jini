import { OfficeError } from '../core/errors.js';
import { patchDocument } from './patches.js';
import type { DocSelection, DocumentPatch, EditorTarget } from './types.js';

export type LiveDocSnapshot = {
  revision: number;
  storedRevision: number;
  dirty: boolean;
  html: string;
  selection?: DocSelection;
};

export type LiveDocOperation = { address: EditorTarget } & (
  { type: 'read' }
  | { type: 'update'; revision: number; html: string }
  | { type: 'save'; revision?: number; storedRevision: number }
);

export type LiveDocRequest = (operation: LiveDocOperation, signal: AbortSignal) => Promise<LiveDocSnapshot | undefined>;

function changed() {
  return new OfficeError('stale-revision', 'The live document changed. Read it again before editing.');
}

export async function updateLiveDocument(input: {
  request: LiveDocRequest;
  address: EditorTarget;
  revision: number;
  storedRevision: number;
  patch: DocumentPatch;
  signal: AbortSignal;
}): Promise<LiveDocSnapshot> {
  const { request, address, revision, storedRevision, patch, signal } = input;
  const live = await request({ type: 'read', address }, signal);
  // Compare both revisions because local edits and persistence advance independently.
  if (!live || live.revision !== revision || live.storedRevision !== storedRevision) throw changed();
  const { html } = patchDocument({ kind: 'Document', html: live.html }, patch, live.selection);
  const next = await request({ type: 'update', address, revision, html }, signal);
  if (!next) throw changed();
  return next;
}
