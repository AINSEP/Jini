export const MEMORY_FIELD_TYPES = ['text', 'number', 'boolean', 'date', 'time', 'date-time', 'duration'] as const;

export type {
  MemoryField, MemoryFieldDefinition, MemoryFilter, MemoryFilterOperator, MemoryScalar, MemoryScalarType, MemorySort,
} from '@jini-ai/core/contracts/memory';
