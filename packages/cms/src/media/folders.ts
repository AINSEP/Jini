import { ToolInputError, type ToolPolicy, type ToolRegistration } from '@jini-ai/core';
import type { KeysetPosition } from '@jini-ai/core/keyset-cursor';
import type { MediaRecord } from './types.js';

export interface MediaFolder {
  readonly id: string;
  readonly parentId: string | null;
  readonly name: string;
  readonly order: number;
  readonly createdAt: string;
  readonly trashedAt: string | null;
  readonly revision: string;
}
type FolderSummary = Pick<MediaFolder, 'id' | 'name'>;
type FolderChange = { kind: 'rename'; name: string } | { kind: 'move'; parentId: string | null }
  | { kind: 'trash' } | { kind: 'restore' };
type FolderLookup = { scope: string; id: string };
type MoveItem = FolderLookup & { folderId: string | null; expectedRevision: string };
interface FolderTransaction {
  get(input: FolderLookup): Promise<MediaFolder | null>;
  /** The host assigns a new revision on insert/update and enforces its sibling uniqueness policy. */
  save(input: { scope: string; folder: MediaFolder }): Promise<MediaFolder>;
  /** Count child folders and assigned items, including hidden rows that would become orphaned. */
  countChildren(input: FolderLookup): Promise<number>;
  /** Bind the host's existing Trash transition in this same transaction. */
  markTrash(input: FolderLookup & { actorId: string; restore: boolean; expectedRevision: string }): Promise<MediaFolder>;
  /** Compare the item's revision, write its one folder field, and preserve the asset identity. */
  moveItem(input: MoveItem): Promise<MediaRecord>;
}
export interface FolderRepo {
  get(input: FolderLookup): Promise<MediaFolder | null>;
  /** Resolve the existing host URL without exposing storage paths or private blobs. */
  getItem(input: FolderLookup): Promise<{ id: string; version: number; folderId: string | null; url: string | null } | null>;
  list(input: { scope: string; parentId: string | null; limit: number; cursor?: string }): Promise<{
    items: readonly (MediaFolder & { itemCount?: number })[]; breadcrumb: readonly FolderSummary[]; nextCursor: string | null;
  }>;
  /** Sort by (createdAt,id) and apply all supplied filters before taking the bounded limit.
   * Check folder membership and scope before exposing rows. The library flag means active documents only. */
  listAssets(input: {
    scope: string; folderId: string | null; library: boolean; query: string; kind: string | undefined;
    after: KeysetPosition | undefined; limit: number;
  }): Promise<readonly MediaRecord[]>;
  /** Serializes tree reads/validation and writes, including moves into folders and Trash transitions. */
  transaction<T>(input: { work: (tx: FolderTransaction) => Promise<T> }): Promise<T>;
}

function invalid(message: string): never { throw new ToolInputError({ message }); }

async function assertParent({ tx, scope, parentId, childId }: {
  tx: Pick<FolderTransaction, 'get'>; scope: string; parentId: string | null; childId?: string;
}) {
  const seen = new Set<string>();
  for (let id = parentId; id !== null;) {
    if (seen.has(id) || id === childId) invalid('Moving this folder would create a cycle.');
    seen.add(id);
    const parent = await tx.get({ scope, id });
    if (!parent || parent.trashedAt !== null) invalid('The parent folder is unavailable.');
    id = parent.parentId;
  }
}

function nameOf(name: string): string {
  const value = name.trim();
  if (!value || value.length > 200) invalid('Folder name must be 1–200 characters.');
  return value;
}

export function createMediaFolders({ repo, mintId, now }: { repo: FolderRepo; mintId: () => string; now: () => string }) {
  return {
    getItem: (input: FolderLookup) => repo.getItem(input),
    list({ scope, parentId, limit = 50, cursor }: { scope: string; parentId: string | null; limit?: number; cursor?: string }) {
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) invalid('Folder limit must be 1–100.');
      return repo.list({ scope, parentId, limit, ...(cursor === undefined ? {} : { cursor }) });
    },
    create({ scope, id = mintId(), parentId, name }: { scope: string; id?: string; parentId: string | null; name: string }) {
      const clean = nameOf(name);
      return repo.transaction({ work: async tx => {
        const existing = await tx.get({ scope, id });
        if (existing) {
          if (existing.name === clean && existing.parentId === parentId && existing.trashedAt === null) return existing;
          return invalid('That folder ID is already in use.');
        }
        await assertParent({ tx, scope, parentId, childId: id });
        return tx.save({ scope, folder: { id, parentId, name: clean, order: 0, createdAt: now(), trashedAt: null, revision: '' } });
      } });
    },
    change({ scope, id, expectedRevision, change, actorId }: FolderLookup & {
      expectedRevision: string; change: FolderChange; actorId: string;
    }) {
      return repo.transaction({ work: async tx => {
        const folder = await tx.get({ scope, id });
        if (!folder || folder.revision !== expectedRevision) return invalid('The folder is unavailable or has changed.');
        if (change.kind === 'restore') {
          if (folder.trashedAt === null) return invalid('Only folders in Trash can be restored.');
          await assertParent({ tx, scope, parentId: folder.parentId });
          return tx.markTrash({ scope, id, actorId, expectedRevision, restore: true });
        }
        if (folder.trashedAt !== null) return invalid('Restore the folder before changing it.');
        if (change.kind === 'trash') {
          if (await tx.countChildren({ scope, id })) return invalid('Only an empty folder can be trashed.');
          return tx.markTrash({ scope, id, actorId, expectedRevision, restore: false });
        }
        if (change.kind === 'rename') return tx.save({ scope, folder: { ...folder, name: nameOf(change.name) } });
        await assertParent({ tx, scope, parentId: change.parentId, childId: id });
        return tx.save({ scope, folder: { ...folder, parentId: change.parentId } });
      } });
    },
    moveItem(input: MoveItem) {
      return repo.transaction({ work: async tx => {
        await assertParent({ tx, scope: input.scope, parentId: input.folderId });
        return tx.moveItem(input);
      } });
    },
  };
}

const str = { type: 'string', minLength: 1 };
const nullable = { anyOf: [str, { type: 'null' }] };
function text(input: Record<string, unknown>, key: string): string {
  const value = input[key];
  return typeof value === 'string' && value.trim() ? value : invalid(`${key} must be nonempty text.`);
}
function parent(input: Record<string, unknown>, key: string): string | null {
  const value = input[key];
  if (value === null) return null;
  return typeof value === 'string' && value.trim() ? value : invalid(`${key} must be a folder ID or null for the root.`);
}
const FOLDER_CHANGE_HELP = 'Set change.kind to rename, move, trash, or restore.';

function decodeChange(value: unknown): FolderChange {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return invalid(FOLDER_CHANGE_HELP);
  const change = value as Record<string, unknown>;
  switch (change.kind) {
    case 'rename': return { kind: 'rename', name: text(change, 'name') };
    case 'move': return { kind: 'move', parentId: parent(change, 'parentId') };
    case 'trash': return { kind: 'trash' };
    case 'restore': return { kind: 'restore' };
    default: return invalid(FOLDER_CHANGE_HELP);
  }
}

export function createMediaFolderToolRegistrations({ folders, policy }: {
  folders: ReturnType<typeof createMediaFolders>; policy: ToolPolicy;
}): ToolRegistration[] {
  const make = (id: string, description: string, readOnly: boolean, properties: Record<string, unknown>, required: string[],
    call: (input: Record<string, unknown>, scope: string, actorId: string) => Promise<unknown>): ToolRegistration => ({
    policy, descriptor: { id, description, readOnly, sideEffects: readOnly ? 'none' : 'mutates-durable-state',
      inputSchema: { type: 'object', properties, required, additionalProperties: false } },
    handler: ({ input, principal, signal }) => {
      signal.throwIfAborted();
      if (!input || typeof input !== 'object' || Array.isArray(input)) return invalid('Expected folder arguments.');
      const fields = input as Record<string, unknown>;
      return call(fields, principal.id, principal.id);
    },
  });
  return [
    make('media.get', 'Read a media item and its host-served URL.', true, { id: str }, ['id'], (input, scope) => folders.getItem({ scope, id: text(input, 'id') })),
    make('media.folder.list', 'List folder children and their breadcrumb.', true,
      { parentId: nullable, cursor: str, limit: { type: 'integer', minimum: 1, maximum: 100 } }, ['parentId'], (input, scope) => folders.list({
        scope, parentId: parent(input, 'parentId'), ...(typeof input.cursor === 'string' ? { cursor: input.cursor } : {}),
        ...(typeof input.limit === 'number' ? { limit: input.limit } : {}),
      })),
    make('media.folder.create', 'Create a media folder.', false, { id: str, parentId: nullable, name: str }, ['parentId', 'name'], (input, scope) => folders.create({
      scope, ...(typeof input.id === 'string' ? { id: input.id } : {}), parentId: parent(input, 'parentId'), name: text(input, 'name'),
    })),
    make('media.folder.change', 'Rename, move, trash or restore an existing folder.', false, { id: str, expectedRevision: str,
      change: { type: 'object', required: ['kind'], properties: { kind: { enum: ['rename', 'move', 'trash', 'restore'] }, name: str, parentId: nullable }, additionalProperties: false },
    }, ['id', 'expectedRevision', 'change'], (input, scope, actorId) => folders.change({
      scope, id: text(input, 'id'), expectedRevision: text(input, 'expectedRevision'), actorId, change: decodeChange(input.change),
    })),
    make('media.move', 'Move an existing media item to a folder, or null for root.', false,
      { id: str, expectedRevision: str, folderId: nullable }, ['id', 'expectedRevision', 'folderId'], (input, scope) => folders.moveItem({
        scope, id: text(input, 'id'), expectedRevision: text(input, 'expectedRevision'), folderId: parent(input, 'folderId'),
      }).then(({ id, version, folderId }) => ({ id, version, folderId }))),
  ];
}
