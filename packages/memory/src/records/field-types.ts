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
