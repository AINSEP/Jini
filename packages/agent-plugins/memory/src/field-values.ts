import { tzWallToUtcCandidates } from '@jini-ai/core/routine-schedule';
import { MEMORY_FIELD_TYPES } from './field-types.js';
import type { MemoryField, MemoryFieldDefinition, MemoryScalar, MemoryScalarType } from './field-types.js';
import { invalid, nonblank, safeValue, text } from './validation.js';

export type FieldKey = string | number | Uint8Array;

interface ScalarValue {
  readonly display: MemoryScalar;
  readonly key: string | number;
}

const DATE = /^\d{4}-\d{2}-\d{2}$/u;
const TIME = /^([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d)(?:\.(\d{1,3}))?)?$/u;
const DATE_TIME = /^(\d{4}-\d{2}-\d{2})T([\d:.]+)(Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)?$/u;
const DURATION = /^(-)?P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d{1,3})?)S)?)?$/u;

export function fieldName(value: unknown): string {
  const name = safeValue(nonblank(value, 'field name', 80));
  if (/[\p{Cc}\p{Surrogate}]/u.test(name)) invalid('Field name must use printable characters.');
  return name;
}

function scalarType(value: unknown, name: string): MemoryScalarType {
  const type = MEMORY_FIELD_TYPES.find(item => item === value);
  return type ?? invalid(`Field "${name}" needs a type of ${MEMORY_FIELD_TYPES.join(', ')}.`);
}

function optionalUnit(value: unknown, type: MemoryScalarType, name: string): string | undefined {
  if (value === undefined) return undefined;
  if (type !== 'number') return invalid(`Field "${name}" accepts a unit only for numbers.`);
  return safeValue(nonblank(value, `unit for "${name}"`, 30));
}

export function fieldDefinition(input: Record<string, unknown>): MemoryFieldDefinition {
  const name = fieldName(input.name);
  if (['createdAt', 'updatedAt', 'deletedAt'].includes(name)) invalid(`Field "${name}" is reserved for record timestamps.`);
  const list = input.type === 'list';
  const item = scalarType(list ? input.itemType : input.type, name);
  if (!list && input.itemType !== undefined) invalid(`Field "${name}" accepts itemType only for a list.`);
  const unit = optionalUnit(input.unit, item, name);
  return { name, type: list ? 'list' : item, ...(list ? { itemType: item } : {}), ...(unit === undefined ? {} : { unit }) };
}

function dateKey(value: string, label: string): number {
  if (!DATE.test(value) || value.startsWith('0000')) return invalid(`${label} must be a calendar date in YYYY-MM-DD format.`);
  const date = new Date(value + 'T00:00:00.000Z');
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== value) {
    return invalid(`${label} must be a valid calendar date in YYYY-MM-DD format.`);
  }
  return date.getTime();
}

function timeKey(value: string, label: string): number {
  const parts = TIME.exec(value);
  if (!parts) return invalid(`${label} must be a time of day in HH:MM or HH:MM:SS.mmm format.`);
  const [, hour, minute, second = '0', fraction = ''] = parts;
  return Number(hour) * 3_600_000 + Number(minute) * 60_000 + Number(second) * 1000 + Number(fraction.padEnd(3, '0'));
}

function durationKey(value: string, label: string): number {
  const parts = DURATION.exec(value);
  if (!parts || !/\d/u.test(value) || value.endsWith('T')) {
    return invalid(`${label} must be a fixed ISO 8601 duration such as P2DT3H or PT15M, using days, hours, minutes and seconds.`);
  }
  const key = durationMillis(parts);
  if (!Number.isSafeInteger(key)) return invalid(`${label} is outside the supported duration range.`);
  return parts[1] && key ? -key : key;
}

function durationMillis(parts: RegExpExecArray): number {
  const [, , days = '0', hours = '0', minutes = '0', seconds = '0'] = parts;
  const [whole, fraction = ''] = seconds.split('.');
  return Number(days) * 86_400_000 + Number(hours) * 3_600_000 + Number(minutes) * 60_000
    + Number(whole) * 1000 + Number(fraction.padEnd(3, '0'));
}

function offsetText(minutes: number): string {
  const absolute = Math.abs(minutes);
  const pad = (part: number) => String(part).padStart(2, '0');
  return `${minutes < 0 ? '-' : '+'}${pad(Math.floor(absolute / 60))}:${pad(absolute % 60)}`;
}

function localOffset(day: string, time: string, zone: string, label: string): string {
  const [year, month, date] = day.split('-').map(Number) as [number, number, number];
  const [hour, minute] = time.split(':').map(Number) as [number, number];
  const matches = tzWallToUtcCandidates({ timezone: zone, year, month, day: date, hour, minute });
  if (matches.length !== 1) return invalid(`${label} needs an explicit offset because that local date-time is ambiguous or unavailable in ${zone}.`);
  const localMinute = Date.parse(`${day}T${time.slice(0, 5)}:00Z`);
  return offsetText((localMinute - matches[0]!.getTime()) / 60_000);
}

function dateTime(value: string, zone: string, label: string): ScalarValue {
  const match = DATE_TIME.exec(value);
  if (!match) return invalid(`${label} must be an ISO date-time such as 2026-01-15T09:30:00+02:00.`);
  const day = match[1]!;
  const time = match[2]!;
  const dayStart = dateKey(day, label);
  const wall = timeKey(time, label);
  const offset = match[3] ?? localOffset(day, time, zone, label);
  const key = offset === 'Z' ? dayStart + wall : dayStart + wall - offsetMinutes(offset) * 60_000;
  return { key, display: `${day}T${time}${offset}` };
}

function offsetMinutes(offset: string): number {
  const minutes = Number(offset.slice(1, 3)) * 60 + Number(offset.slice(-2));
  return offset.startsWith('-') ? -minutes : minutes;
}

function numberValue(value: unknown, label: string): ScalarValue {
  if (typeof value !== 'number' || !Number.isFinite(value) || (Number.isInteger(value) && !Number.isSafeInteger(value))) {
    return invalid(`${label} must be a finite number with safe integer precision.`);
  }
  return { display: value, key: value === 0 ? 0 : value };
}

function temporalValue(type: MemoryScalarType, value: unknown, zone: string, label: string): ScalarValue {
  const input = text(value, label, 80);
  switch (type) {
    case 'date': return { display: input, key: dateKey(input, label) };
    case 'time': return { display: input, key: timeKey(input, label) };
    case 'duration': return { display: input, key: durationKey(input, label) };
    default: return dateTime(input, zone, label);
  }
}

export function scalarValue(type: MemoryScalarType, value: unknown, zone: string, label: string): ScalarValue {
  switch (type) {
    case 'text': {
      const input = text(value, label, 4096);
      if (/\p{Surrogate}/u.test(input)) return invalid(`${label} must contain valid Unicode text.`);
      return { display: input, key: input };
    }
    case 'number': return numberValue(value, label);
    case 'boolean':
      if (typeof value !== 'boolean') return invalid(`${label} must be true or false.`);
      return { display: value, key: Number(value) };
    default: return temporalValue(type, value, zone, label);
  }
}

function orderedBytes(key: string | number): Buffer {
  if (typeof key === 'string') return Buffer.from(key + '\0');
  // Big-endian IEEE-754 needs its sign transformed to make byte order match numeric order.
  const bytes = Buffer.alloc(8);
  bytes.writeDoubleBE(key);
  const bits = bytes.readBigUInt64BE();
  bytes.writeBigUInt64BE(key < 0 ? ~bits & 0xffffffffffffffffn : bits ^ 0x8000000000000000n);
  return bytes;
}

export function fieldValue(definition: MemoryFieldDefinition, value: unknown, zone: string): {
  readonly value: MemoryField['value']; readonly key: FieldKey; readonly members: readonly (string | number)[];
} {
  const label = `Value for "${definition.name}"`;
  if (definition.type !== 'list') {
    const parsed = scalarValue(definition.type, value, zone, label);
    return { value: parsed.display, key: parsed.key, members: [] };
  }
  if (!Array.isArray(value) || value.length > 64) return invalid(`${label} must be a list of up to 64 ${definition.itemType} values.`);
  const itemType = scalarType(definition.itemType, definition.name);
  const items = value.map(item => scalarValue(itemType, item, zone, label));
  const members = items.map(item => item.key);
  return { value: items.map(item => item.display), key: Buffer.concat(members.map(orderedBytes)), members };
}
