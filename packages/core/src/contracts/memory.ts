/** Types shared by chat hosts and interchangeable memory implementations. */
export type MemoryScalarType = 'text' | 'number' | 'boolean' | 'date' | 'time' | 'date-time' | 'duration';
export type MemoryScalar = string | number | boolean;

export interface MemoryFieldDefinition {
  readonly name: string;
  readonly type: MemoryScalarType | 'list';
  readonly itemType?: MemoryScalarType;
  readonly unit?: string;
}

export interface MemoryField extends MemoryFieldDefinition {
  readonly value: MemoryScalar | readonly MemoryScalar[];
}

export type MemoryFilterOperator = 'eq' | 'ne' | 'lt' | 'lte' | 'gt' | 'gte' | 'between' | 'contains' | 'in' | 'set' | 'notSet';

export interface MemoryFilter {
  readonly field: string;
  readonly op: MemoryFilterOperator;
  readonly value?: unknown;
  readonly unit?: string;
}

export interface MemorySort {
  readonly field: string;
  readonly direction?: 'asc' | 'desc';
}

export type MemoryType = 'note' | 'procedure';
export type MemoryVisibility = 'private' | 'shared';
export interface MemoryAccess {
  readonly appId?: string | null;
  readonly userId?: string | null;
}

export type NoteKind = 'preference' | 'location' | 'note' | 'person' | 'project' | 'account' | 'thing';

export interface MemoryRef {
  readonly type: MemoryType;
  readonly id: string;
}

export interface MemorySummary extends MemoryRef {
  readonly title: string;
  readonly appId: string | null;
}

export interface MemoryHit extends MemorySummary {
  readonly snippet: string;
}

export type MemorySource = 'user' | 'inferred';

export interface MemoryTrust {
  readonly source: MemorySource;
  readonly lastConfirmedAt: number | null;
  readonly replacedBy: MemoryRef | null;
  readonly timesUsed: number;
  readonly lastUsedAt: number | null;
  readonly pinned: boolean;
}

interface RecordMetadata extends MemorySummary, MemoryTrust {
  readonly userId: string | null;
  readonly visibility: MemoryVisibility;
  readonly fields: readonly MemoryField[];
  readonly tags: readonly string[];
  readonly aliases: readonly string[];
  readonly createdBy: string;
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly deletedAt: number | null;
}

export interface MemoryNote extends RecordMetadata {
  readonly type: 'note';
  readonly kind: NoteKind;
  readonly body: string;
}

export interface MemoryProcedure extends RecordMetadata {
  readonly type: 'procedure';
  readonly whenToUse: string;
  readonly steps: string;
  readonly watchFor: string;
}

export type MemoryRecord = MemoryNote | MemoryProcedure;

interface SaveFields {
  readonly id?: string | undefined;
  readonly fields?: readonly MemoryField[] | undefined;
  readonly visibility?: MemoryVisibility | undefined;
  readonly source?: MemorySource | undefined;
  readonly confirmed?: boolean | undefined;
  readonly pinned?: boolean | undefined;
  readonly replacedBy?: MemoryRef | null | undefined;
  readonly title?: string | undefined;
  readonly tags?: readonly string[] | undefined;
  readonly aliases?: readonly string[] | undefined;
  readonly appId?: string | null | undefined;
}

type OptionalFields<T, K extends keyof T> = { readonly [P in K]?: T[P] | undefined };

export type SaveNote = SaveFields & { readonly type: 'note' } & OptionalFields<MemoryNote, 'kind' | 'body'>;
export type SaveProcedure = SaveFields & { readonly type: 'procedure' } & OptionalFields<MemoryProcedure, 'whenToUse' | 'steps' | 'watchFor'>;
export type SaveMemory = SaveNote | SaveProcedure;

export interface BrowseMemory extends MemoryAccess {
  readonly deleted?: boolean | 'all';
  readonly query?: string;
  readonly filters?: readonly MemoryFilter[];
  readonly sort?: MemorySort;
  readonly limit?: number;
  readonly offset?: number;
}

export type MemorySearch = BrowseMemory;


type MemoryResult<T> = T | Promise<T>;

export interface MemoryRecordStore {
  search(query?: MemorySearch): MemoryResult<readonly MemoryHit[]>;
  list(query?: BrowseMemory): MemoryResult<readonly MemorySummary[]>;
  listFields(access?: MemoryAccess): MemoryResult<readonly MemoryFieldDefinition[]>;
  profileForChat?(user: string): MemoryResult<string>;
  read(ref: MemoryRef, access?: MemoryAccess & { includeDeleted?: boolean }): MemoryResult<MemoryRecord>;
  save(input: SaveMemory, access: MemoryAccess & { createdBy: string }): MemoryResult<MemoryRecord>;
  delete(ref: MemoryRef, access?: MemoryAccess): MemoryResult<MemoryRecord>;
  restore(ref: MemoryRef, access?: MemoryAccess): MemoryResult<MemoryRecord>;
  markUsed(ref: MemoryRef, access?: MemoryAccess): MemoryResult<MemoryRecord>;
}

export interface MemoryToolLesson {
  readonly toolName: string;
  readonly problem: string;
  readonly correctCall: Readonly<Record<string, string>>;
  readonly timesSeen: number;
  readonly timesShown: number;
  readonly timesHelped: number;
  readonly lastSeenAt: number;
}

/** Chat composition receives an optional binding selected by the host's plugin activation state. */
export interface MemoryHostBinding {
  readonly store: MemoryRecordStore;
  readonly instructions: string;
  recall(userMessage: string, user: string, app: string | null): MemoryResult<string>;
  lessonForToolFailure(toolName: string, schema: unknown, error: unknown): MemoryResult<MemoryToolLesson | null>;
}
