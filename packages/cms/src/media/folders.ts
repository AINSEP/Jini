import { arg, defineTool, ToolInputError, type ToolDescriptor, type ToolPolicy, type ToolRegistration } from '@jini-ai/core';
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
type BulkMoveItem = Pick<MoveItem, 'id' | 'expectedRevision'>;
const MAX_BULK_MOVE_ITEMS = 100;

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

function validatedMoveItems(items: readonly BulkMoveItem[]): readonly BulkMoveItem[] {
  // Bound the transaction and reject duplicate compare-and-set writes to the same asset.
  if (items.length === 0 || items.length > MAX_BULK_MOVE_ITEMS) invalid('Select 1–100 media items.');
  const ids = new Set<string>();
  return items.map(item => {
    const id = text({ ...item }, 'id');
    const expectedRevision = text({ ...item }, 'expectedRevision');
    // A repeated ID cannot use its original revision twice.
    if (ids.has(id)) invalid('Each media item must appear only once.');
    ids.add(id);
    return { id, expectedRevision };
  });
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
    moveItems({ scope, folderId, items }: { scope: string; folderId: string | null; items: readonly BulkMoveItem[] }) {
      const selected = validatedMoveItems(items);
      return repo.transaction({ work: async tx => {
        await assertParent({ tx, scope, parentId: folderId });
        const moved: MediaRecord[] = [];
        // Keep writes serial on the same transaction and let any failure roll back the batch.
        for (const item of selected) moved.push(await tx.moveItem({ ...item, scope, folderId }));
        return moved;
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

const nullableFolder = {
  description: 'Folder id. Use null for the top level.',
  anyOf: [arg.string({ description: 'The id of an existing folder.' }, { minLength: 1 }), { type: 'null' }],
};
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

const folderToolPresentation = {
  get: {
    id: 'media.get',
    purpose: 'Read one saved media item and its link.',
    description: `Read one saved media item and its link.
Use when: You already know the asset id and need its current location or address.
Don't use when: You need to find an item by its title or file name. Use media_list_assets.
Arguments: Get the id from a media list or save result.
Returns: Read id, version, folderId, and url. A private or unavailable link can be null.
Side effects: Reads an asset without changing it or opening its bytes.
Fails when: The id is invalid. An asset unavailable to you can return null.`,
    inputExample: { id: 'example-asset' },
    metadata: { title: 'Read a media item link', search: {
      keywords: 'media item link URL get read asset public address id location folder version',
      queries: [
        'Get the link to this exact media item.',
        'Where is this media asset stored and what is its URL?',
        'Read the saved URL for the asset with this id.',
      ],
    } },
  },
  list: {
    id: 'media.folder.list',
    purpose: 'List child folders and the path to the current media folder.',
    description: `List child folders and the path to the current media folder.
Use when: You need to browse the media folder tree or find a folder id.
Don't use when: You want the files inside a folder. Use media_list_assets with its id.
Arguments: Use null for the top level or a folder id for its children. Follow nextCursor with the same parent to continue.
Returns: Read items for the child folders, breadcrumb for their parent path, and nextCursor for the next page.
Side effects: Reads the folder tree without moving or changing anything.
Fails when: The page size is invalid or the folder list is unavailable.`,
    inputExample: { parentId: null },
    metadata: { title: 'List media folders', search: {
      keywords: 'media library folder folders list browse children subfolder breadcrumb path root tree',
      queries: [
        'Show me the top-level media folders.',
        'List the subfolders inside this library folder.',
        'Show the breadcrumb path and child folders for this media folder.',
      ],
    } },
  },
  create: {
    id: 'media.folder.create',
    purpose: 'Create a folder for organizing media assets.',
    description: `Create a folder for organizing media assets.
Use when: You want a new top-level folder or a subfolder for related items.
Don't use when: You need to rename or move a folder that already exists. Use media.folder.change.
Arguments: Use null for the top level or choose a parent id from media.folder.list.
Returns: The created folder with its id, parent, name, and revision.
Side effects: Adds the folder. Repeating the same creation with the same supplied id, name, and parent returns the existing folder.
Fails when: The name is invalid, the parent is unavailable, the id is in use, or the move would create a cycle.`,
    inputExample: { name: 'Campaign photos', parentId: null },
    metadata: { title: 'Create a media folder', search: {
      keywords: 'media file library create new folder add subfolder directory organize group assets',
      queries: [
        'Create a folder for the campaign photos.',
        'Add a subfolder under this media library folder.',
        'Make a new top-level folder for uploaded videos.',
      ],
    } },
  },
  change: {
    id: 'media.folder.change',
    purpose: 'Rename, move, trash, or restore a media folder.',
    description: `Rename, move, trash, or restore a media folder.
Use when: You need to change a folder’s name or location, remove an empty folder, or bring one back from the Trash.
Don't use when: You want to move only an individual media item. Use media.move.
Arguments: Use the folder’s current revision. Set change.kind to rename, move, trash, or restore and send the new name or parent as appropriate.
Returns: The updated folder, including its current revision and whether it is in the Trash.
Side effects: Saves the folder change. A folder containing any other folder or file cannot be trashed.
Fails when: The folder has changed, the parent is unavailable, the change would create a cycle, or the action is invalid for the folder’s state.`,
    inputExample: { id: 'example-folder', expectedRevision: '1', change: { kind: 'rename', name: 'Archived photos' } },
    metadata: { title: 'Change a media folder', search: {
      keywords: 'media folder rename move trash restore change organize directory empty recover library',
      queries: [
        'Rename this media folder to Archived Photos.',
        'Move this folder under our campaign assets folder.',
        'Restore an empty media folder from the Trash.',
        'Move the empty media folder to Trash.',
      ],
    } },
  },
  move: {
    id: 'media.move',
    purpose: 'Move media items to another folder.',
    description: `Move media items to another folder.
Use when: You want to organize a saved image, video, or other asset in a different folder.
Don't use when: You want to move a folder with its contents. Use media.folder.change.
Arguments: Use id and expectedRevision for a single move. For a batch, supply items with id and expectedRevision for each asset. Use a folder id from media.folder.list, or null for the top level.
Returns: Read id, version, and folderId for the updated asset or each asset in a batch.
Side effects: Changes the asset’s folder without replacing its contents or id.
Fails when: The item is unavailable, the revision is stale, the destination is missing, or you lack permission.`,
    inputExample: { id: 'example-asset', expectedRevision: '1', folderId: 'example-folder' },
    metadata: { title: 'Move a media item', search: {
      keywords: 'move media image photo video asset file folder relocate organize library item',
      queries: [
        'Move this photo to the campaign folder.',
        'Put this saved video back at the top level of the media library.',
        'Relocate this one media item to another folder.',
      ],
    } },
  },
} as const;

const moveItemFields = {
  id: arg.string({ description: 'The media item id.' }, { minLength: 1 }),
  expectedRevision: arg.string({ description: 'The item’s current revision.' }, { minLength: 1 }),
};

function readMoveItems(value: unknown): BulkMoveItem[] {
  // An invalid nested element must fail before the folder transaction starts.
  if (!Array.isArray(value)) return invalid('Expected an array of media items.');
  return value.map(item => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return invalid('Expected a media item with its revision.');
    return { id: text(item, 'id'), expectedRevision: text(item, 'expectedRevision') };
  });
}

function movedItemView({ id, version, folderId }: MediaRecord) {
  return { id, version, folderId };
}

async function moveThroughTool(folders: ReturnType<typeof createMediaFolders>, input: Record<string, unknown>, scope: string) {
  const folderId = parent(input, 'folderId');
  // Keep the original single-item response for existing callers.
  if (!Object.hasOwn(input, 'items')) {
    return movedItemView(await folders.moveItem({ scope, folderId, id: text(input, 'id'), expectedRevision: text(input, 'expectedRevision') }));
  }
  // Mixing the two forms makes it unclear which assets the operator selected.
  if (Object.hasOwn(input, 'id') || Object.hasOwn(input, 'expectedRevision')) return invalid('Choose a single item or a batch.');
  const moved = await folders.moveItems({ scope, folderId, items: readMoveItems(input.items) });
  return { items: moved.map(movedItemView) };
}

export function createMediaFolderToolRegistrations({ folders, policy }: {
  folders: ReturnType<typeof createMediaFolders>; policy: ToolPolicy;
}): ToolRegistration[] {
  const make = (presentation: Pick<ToolDescriptor, 'id' | 'inputExample' | 'metadata'> & { description: string; purpose: string },
    readOnly: boolean, properties: Record<string, unknown>, required: string[],
    call: (input: Record<string, unknown>, scope: string, actorId: string) => Promise<unknown>): ToolRegistration => ({
    policy, descriptor: defineTool({ ...presentation, readOnly, sideEffects: readOnly ? 'none' : 'mutates-durable-state',
      inputSchema: { type: 'object', properties, required, additionalProperties: false } }),
    handler: ({ input, principal, signal }) => {
      signal.throwIfAborted();
      if (!input || typeof input !== 'object' || Array.isArray(input)) return invalid('Expected folder arguments.');
      const fields = input as Record<string, unknown>;
      return call(fields, principal.id, principal.id);
    },
  });
  return [
    make(folderToolPresentation.get, true, { id: arg.string({ description: 'A saved media item id.' }, { minLength: 1 }) }, ['id'], (input, scope) => folders.getItem({ scope, id: text(input, 'id') })),
    make(folderToolPresentation.list, true,
      { parentId: nullableFolder, cursor: arg.string({ description: 'The nextCursor from the preceding page.' }, { minLength: 1 }), limit: arg.number({ description: 'Number of folders per page, normally 50.' }, { integer: true, minimum: 1, maximum: 100 }) }, ['parentId'], (input, scope) => folders.list({
        scope, parentId: parent(input, 'parentId'), ...(typeof input.cursor === 'string' ? { cursor: input.cursor } : {}),
        ...(typeof input.limit === 'number' ? { limit: input.limit } : {}),
      })),
    make(folderToolPresentation.create, false, { id: arg.string({ description: 'Optional stable id if the same creation may be retried.' }, { minLength: 1 }), parentId: nullableFolder, name: arg.string({ description: 'The new folder name.' }, { minLength: 1 }) }, ['parentId', 'name'], (input, scope) => folders.create({
      scope, ...(typeof input.id === 'string' ? { id: input.id } : {}), parentId: parent(input, 'parentId'), name: text(input, 'name'),
    })),
    make(folderToolPresentation.change, false, {
      id: arg.string({ description: 'The folder id from media.folder.list.' }, { minLength: 1 }),
      expectedRevision: arg.string({ description: 'The folder’s current revision.' }, { minLength: 1 }),
      change: { type: 'object', description: 'The change to apply to the folder.', required: ['kind'], properties: {
        kind: arg.enum({ values: ['rename', 'move', 'trash', 'restore'], description: 'rename changes its name, move changes its parent, trash removes an empty folder, and restore brings a folder back.' }),
        name: arg.string({ description: 'The new name when renaming.' }, { minLength: 1 }),
        parentId: nullableFolder,
      }, additionalProperties: false },
    }, ['id', 'expectedRevision', 'change'], (input, scope, actorId) => folders.change({
      scope, id: text(input, 'id'), expectedRevision: text(input, 'expectedRevision'), actorId, change: decodeChange(input.change),
    })),
    make(folderToolPresentation.move, false, {
      ...moveItemFields,
      folderId: nullableFolder,
      items: { type: 'array', description: 'Media items to move together.', minItems: 1, maxItems: MAX_BULK_MOVE_ITEMS,
        items: { type: 'object', properties: moveItemFields, required: ['id', 'expectedRevision'], additionalProperties: false } },
    }, ['folderId'], (input, scope) => moveThroughTool(folders, input, scope)),
  ];
}
