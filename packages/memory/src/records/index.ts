/** Browser-safe contracts for the host's private memory database. */
export const MEMORY_TYPES = ['note', 'procedure'] as const;
export const NOTE_KINDS = ['preference', 'location', 'note'] as const;

export type MemoryType = typeof MEMORY_TYPES[number];
export type NoteKind = typeof NOTE_KINDS[number];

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

interface RecordMetadata extends MemorySummary {
  readonly tags: readonly string[];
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
  readonly lastUsedAt: number | null;
}

export type MemoryRecord = MemoryNote | MemoryProcedure;

interface SaveFields {
  readonly id?: string | undefined;
  readonly title?: string | undefined;
  readonly tags?: readonly string[] | undefined;
  readonly appId?: string | null | undefined;
}

type OptionalFields<T, K extends keyof T> = { readonly [P in K]?: T[P] | undefined };

export type SaveNote = SaveFields & { readonly type: 'note' } & OptionalFields<MemoryNote, 'kind' | 'body'>;
export type SaveProcedure = SaveFields & { readonly type: 'procedure' } & OptionalFields<MemoryProcedure, 'whenToUse' | 'steps' | 'watchFor'>;
export type SaveMemory = SaveNote | SaveProcedure;

export interface BrowseMemory {
  readonly deleted?: boolean;
  readonly limit?: number;
  readonly offset?: number;
}
