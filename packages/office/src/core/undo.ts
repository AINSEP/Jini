import type { RevisionMatch } from './storage-contracts.js';
import { OfficeError } from './errors.js';

type Target = RevisionMatch<string> & { node?: string };
type Saved = { revision: number };

interface Editable {
  edit(input: Target, ...options: unknown[]): Promise<Saved>;
  undo(target: Target): Promise<Saved>;
}

/** Host-owned history for a document, workbook or deck editor. Keep the inverse for as long as the change is undoable. */
export interface OfficeUndoPort<Port extends Editable> {
  record(change: {
    readonly input: Parameters<Port['edit']>[0];
    readonly revision: number;
    undo(): Promise<Saved>;
  }): void;
}

type Cursor = { edit: number; revision: number };

function inverse(port: Editable, cursor: Cursor, target: Target, revision: number, previous: number) {
  return async () => {
    if (cursor.edit !== revision) throw new OfficeError('stale-revision', 'Undo the latest Office edit first.');
    const restored = await port.undo({ ...target, expectedRevision: cursor.revision });
    // Undo writes a new revision. The preceding edit can now be undone at that revision only.
    cursor.edit = previous;
    cursor.revision = restored.revision;
    return restored;
  };
}

/** Wrap the editor once per host session. Only committed, revision-changing edits enter the host stack.
 * Replay delegates to the original editor so its revision, protection and review rules still apply.
 */
export function withOfficeUndo<Port extends Editable>(port: Port, host: OfficeUndoPort<Port>): Port {
  const cursors = new Map<string, Cursor>();
  async function edit(input: Parameters<Port['edit']>[0], ...options: unknown[]) {
    const { ref, node, expectedRevision } = input;
    const target = { ref, expectedRevision, ...(node === undefined ? {} : { node }) };
    const change = structuredClone(input);
    const saved = await port.edit(input, ...options);
    if (saved.revision === expectedRevision) return saved;
    const key = JSON.stringify([ref, node]);
    const cursor = cursors.get(key) ?? { edit: expectedRevision, revision: expectedRevision };
    const previous = cursor.revision === expectedRevision ? cursor.edit : expectedRevision;
    cursor.edit = cursor.revision = saved.revision;
    cursors.set(key, cursor);
    host.record({ input: change, revision: saved.revision, undo: inverse(port, cursor, target, saved.revision, previous) });
    return saved;
  }
  return new Proxy(port, {
    get(original, key) {
      if (key === 'edit') return edit;
      const value = Reflect.get(original, key);
      return typeof value === 'function' ? value.bind(original) : value;
    },
  });
}
