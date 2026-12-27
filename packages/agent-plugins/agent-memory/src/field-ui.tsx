import { useState } from 'react';
import type { BrowseMemory, MemoryField, MemoryFieldDefinition, MemoryFilter, MemoryFilterOperator, MemoryScalar, MemorySort } from './index.js';
import { MEMORY_FIELD_TYPES } from './field-types.js';
import type { MemoryAdminKit } from './react.js';

type DraftField = { name: string; type: MemoryField['type']; itemType: NonNullable<MemoryField['itemType']>; unit: string; raw: string };

const TYPES = [...MEMORY_FIELD_TYPES, 'list'] as const;
const OPTIONS = TYPES.map(value => ({ value, label: value }));
const SCALAR_OPTIONS = OPTIONS.filter(option => option.value !== 'list');
const BLANK: DraftField = { name: '', type: 'text', itemType: 'text', unit: '', raw: '' };
const FILTER_OPTIONS: readonly { value: MemoryFilterOperator; label: string }[] = [
  { value: 'eq', label: 'Equals' }, { value: 'ne', label: 'Not equal' },
  { value: 'lt', label: 'Less than' }, { value: 'lte', label: 'At most' },
  { value: 'gt', label: 'Greater than' }, { value: 'gte', label: 'At least' },
  { value: 'between', label: 'Between' }, { value: 'contains', label: 'Contains' },
  { value: 'in', label: 'Is one of' }, { value: 'set', label: 'Is set' }, { value: 'notSet', label: 'Is not set' },
];
const TIMESTAMPS: readonly MemoryFieldDefinition[] = [
  { name: 'createdAt', type: 'date-time' }, { name: 'updatedAt', type: 'date-time' }, { name: 'deletedAt', type: 'date-time' },
];

export function fieldDrafts(fields: readonly MemoryField[]): DraftField[] {
  return fields.map(field => ({
    name: field.name, type: field.type, itemType: field.itemType ?? 'text', unit: field.unit ?? '',
    raw: Array.isArray(field.value) ? JSON.stringify(field.value) : String(field.value),
  }));
}

function valueType(field: MemoryFieldDefinition) {
  return field.type === 'list' ? field.itemType : field.type;
}

function operandType(field: MemoryFieldDefinition, op: MemoryFilterOperator) {
  if (op === 'contains') return valueType(field) ?? 'text';
  return field.type;
}

function numeric(raw: string): number {
  if (!raw.trim() || !Number.isFinite(Number(raw))) throw new Error('Enter a valid number.');
  return Number(raw);
}

function inputValue(type: MemoryField['type'], raw: string): MemoryField['value'] {
  switch (type) {
    case 'number': return numeric(raw);
    case 'boolean':
      if (raw !== 'true' && raw !== 'false') throw new Error('Choose true or false.');
      return raw === 'true';
    case 'list': {
      let parsed: unknown;
      try { parsed = JSON.parse(raw); } catch { throw new Error('Enter a JSON list such as [2, 10.5].'); }
      if (!Array.isArray(parsed)) throw new Error('Enter a JSON list such as [2, 10.5].');
      return parsed as MemoryScalar[];
    }
    default: return raw;
  }
}

export function savedFields(drafts: readonly DraftField[]): MemoryField[] {
  return drafts.map(field => ({
    name: field.name, type: field.type, ...(field.type === 'list' ? { itemType: field.itemType } : {}),
    ...(field.unit.trim() ? { unit: field.unit.trim() } : {}), value: inputValue(field.type, field.raw),
  }));
}

function TypedInput({ type, value, change, kit, label, disabled }: {
  type: MemoryField['type']; value: string; change: (value: string) => void;
  kit: MemoryAdminKit; label: string; disabled?: boolean;
}) {
  const { TextArea, TextField, Select } = kit;
  const control = { label, value, disabled: Boolean(disabled), onValueChange: ({ value }: { value: string }) => change(value) };
  if (type === 'text' || type === 'list') return <TextArea {...control} rows={2}/>;
  if (type === 'boolean') return <Select {...control} options={[{ value: '', label: 'Choose' }, { value: 'true', label: 'True' }, { value: 'false', label: 'False' }]}/>;
  if (type === 'number' || type === 'date' || type === 'time') {
    return <label>{label}<input type={type} step="any" disabled={disabled} value={value} onChange={event => change(event.currentTarget.value)}/></label>;
  }
  return <TextField {...control}/>;
}

function FieldRow({ field, change, remove, kit, locked }: {
  field: DraftField; change: (field: DraftField) => void; remove: () => void; kit: MemoryAdminKit; locked: boolean;
}) {
  const { Button, Select, TextField } = kit;
  return <fieldset disabled={locked}>
    <TextField label="Field name" value={field.name} onValueChange={({ value }) => change({ ...field, name: value })}/>
    <Select label="Field type" value={field.type} options={OPTIONS} onValueChange={({ value }) => {
      const type = TYPES.find(item => item === value);
      if (type) change({ ...field, type, unit: '', raw: '' });
    }}/>
    {field.type === 'list' && <Select label="List item type" value={field.itemType} options={SCALAR_OPTIONS}
      onValueChange={({ value }) => {
        const itemType = MEMORY_FIELD_TYPES.find(item => item === value);
        if (itemType) change({ ...field, itemType, unit: '', raw: '' });
      }}/>}
    {valueType(field) === 'number' && <TextField label="Unit" value={field.unit}
      onValueChange={({ value }) => change({ ...field, unit: value })}/>}
    <TypedInput type={field.type} label={field.type === 'list' ? 'Field value (JSON list)' : 'Field value'} value={field.raw}
      change={raw => change({ ...field, raw })} kit={kit}/>
    {!locked && <Button type="button" onPress={remove}>Remove field</Button>}
  </fieldset>;
}

export function FieldsEditor({ fields, change, kit, locked }: {
  fields: readonly DraftField[]; change: (fields: DraftField[]) => void; kit: MemoryAdminKit; locked: boolean;
}) {
  return <section aria-label="Typed fields">
    {fields.map((field, index) => <FieldRow key={index} field={field} kit={kit} locked={locked}
      change={next => change(fields.map((current, position) => position === index ? next : current))}
      remove={() => change(fields.filter((_current, position) => position !== index))}/>)}
    {!locked && <kit.Button type="button" disabled={fields.length >= 32}
      onPress={() => change([...fields, BLANK])}>Add field</kit.Button>}
  </section>;
}

function filterFor(field: MemoryFieldDefinition, op: MemoryFilterOperator, raw: string): MemoryFilter {
  const base = { field: field.name, op, ...(field.unit === undefined ? {} : { unit: field.unit }) };
  if (op === 'set' || op === 'notSet') return base;
  if (op === 'between' || op === 'in') return { ...base, value: inputValue('list', raw) };
  return { ...base, value: inputValue(operandType(field, op), raw) };
}

function queryOf(query: string, filters: MemoryFilter[], sort: string, direction: 'asc' | 'desc'): BrowseMemory {
  const ordering: MemorySort | undefined = sort ? { field: sort, direction } : undefined;
  return { query, filters, ...(ordering ? { sort: ordering } : {}) };
}

export function MemoryQueryControls({ definitions, kit, apply }: {
  definitions: readonly MemoryFieldDefinition[]; kit: MemoryAdminKit; apply: (query: BrowseMemory) => void;
}) {
  const { Button, Notice, Select, TextField } = kit;
  const choices = [...TIMESTAMPS, ...definitions];
  const [query, setQuery] = useState('');
  const [name, setName] = useState('');
  const [op, setOp] = useState<MemoryFilterOperator>('eq');
  const [raw, setRaw] = useState('');
  const [filters, setFilters] = useState<MemoryFilter[]>([]);
  const [sort, setSort] = useState('');
  const [direction, setDirection] = useState<'asc' | 'desc'>('asc');
  const [error, setError] = useState('');
  const options = choices.map(field => ({ value: field.name, label: field.unit ? `${field.name} (${field.unit})` : field.name }));
  const field = choices.find(field => field.name === name);

  function addFilter() {
    if (!field) return;
    try {
      setFilters([...filters, filterFor(field, op, raw)]);
      setError('');
      setName('');
      setRaw('');
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Check the filter value.');
    }
  }

  function submit() {
    try {
      apply(queryOf(query, field ? [...filters, filterFor(field, op, raw)] : filters, sort, direction));
      setError('');
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Check the search choices.');
    }
  }

  return <form aria-label="Find memory records" onSubmit={event => { event.preventDefault(); submit(); }}>
    <TextField label="Search memory" value={query} onValueChange={({ value }) => setQuery(value)}/>
    <Select label="Filter field" value={name} options={[{ value: '', label: 'Choose a field' }, ...options]}
      onValueChange={({ value }) => { setName(value); setRaw(''); }}/>
    {field && <>
      <Select label="Filter operation" value={op} options={FILTER_OPTIONS} onValueChange={({ value }) => {
        const next = FILTER_OPTIONS.find(option => option.value === value);
        if (next) setOp(next.value);
      }}/>
      <FilterValue field={field} op={op} raw={raw} setRaw={setRaw} kit={kit}/>
      <Button type="button" disabled={filters.length >= 16} onPress={addFilter}>Add filter</Button>
    </>}
    {filters.map((filter, index) => <div key={index}>
      {filter.field} · {FILTER_OPTIONS.find(option => option.value === filter.op)?.label}
      {filter.value === undefined ? '' : ` · ${JSON.stringify(filter.value)}`}
      <Button type="button" onPress={() => setFilters(filters.filter((_item, position) => position !== index))}>Remove filter</Button>
    </div>)}
    <Select label="Sort by" value={sort} options={[{ value: '', label: 'Default order' }, ...options]}
      onValueChange={({ value }) => setSort(value)}/>
    {sort && <Select label="Sort direction" value={direction} options={[{ value: 'asc', label: 'Ascending' }, { value: 'desc', label: 'Descending' }]}
      onValueChange={({ value }) => setDirection(value === 'desc' ? 'desc' : 'asc')}/>}
    {error && <Notice tone="danger">{error}</Notice>}
    <Button type="submit">Apply</Button>
  </form>;
}

function FilterValue({ field, op, raw, setRaw, kit }: {
  field: MemoryFieldDefinition; op: MemoryFilterOperator; raw: string; setRaw: (value: string) => void; kit: MemoryAdminKit;
}) {
  if (op === 'set' || op === 'notSet') return null;
  if (op === 'between' || op === 'in') return <TypedInput type="list" label="Filter values (JSON list)" value={raw} change={setRaw} kit={kit}/>;
  return <TypedInput type={operandType(field, op)} label="Filter value" value={raw} change={setRaw} kit={kit}/>;
}
