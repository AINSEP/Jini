export const MEMORY_FIELD_TYPES = ['text', 'number', 'boolean', 'date', 'time', 'date-time', 'duration'] as const;

export type MemoryScalarType = typeof MEMORY_FIELD_TYPES[number];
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
