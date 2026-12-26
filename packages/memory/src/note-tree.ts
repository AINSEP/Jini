/** @module note-tree
 * Pure projection of note summaries into the folder/entry tree behind `NoteStore.buildTree`, testable without
 * the filesystem-backed store. Split out of `note-store.ts` to keep that file under the size limit.
 */
import type { NoteEntrySummary, NoteTreeNode } from './note-store.js';

function capitalize(s: string): string {
  return s.length === 0 ? s : s[0]!.toUpperCase() + s.slice(1);
}

function folderId(type: string): string {
  return `folder:${type}`;
}

function toIsoTime(ms: number): string {
  return new Date(ms).toISOString();
}

/** One derived folder per host-declared type, in declaration order, each followed by its entries. */
export function buildNoteTree(
  { entries, validTypes }: { entries: readonly NoteEntrySummary[]; validTypes: readonly string[] }, _optional: Record<string, never> = {},
): NoteTreeNode[] {
  const byType = new Map<string, NoteEntrySummary[]>();
  for (const type of validTypes) byType.set(type, []);
  for (const entry of entries) {
    const list = byType.get(entry.type) ?? [];
    list.push(entry);
    byType.set(entry.type, list);
  }

  const nodes: NoteTreeNode[] = [];
  for (const type of validTypes) {
    // `byType` was seeded with every `validTypes` member just
    // above, so a key drawn from that same list is always present here
    // (an entry whose type falls outside `validTypes` — see line above —
    // adds an extra key, but this loop never visits that extra key).
    const children = byType.get(type)!;
    const folderUpdatedAt = children.reduce((latest, entry) => Math.max(latest, entry.updatedAt), 0);
    const id = folderId(type);
    nodes.push({
      id,
      parentId: null,
      path: `/${type}`,
      name: capitalize(type),
      description: `${capitalize(type)} notes`,
      kind: 'folder',
      type,
      createdAt: toIsoTime(folderUpdatedAt),
      updatedAt: toIsoTime(folderUpdatedAt),
      childrenCount: children.length,
    });
    for (const entry of children) {
      nodes.push({
        id: entry.id,
        parentId: id,
        path: `/${type}/${entry.id}`,
        name: entry.name,
        description: entry.description,
        kind: 'entry',
        type: entry.type,
        createdAt: toIsoTime(entry.updatedAt),
        updatedAt: toIsoTime(entry.updatedAt),
        childrenCount: 0,
      });
    }
  }
  return nodes;
}
