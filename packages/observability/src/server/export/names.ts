/** @file What may leave this computer as a name. Text that does not look like a fixed label is left
 * out whole, never cleaned up: a prompt, an address or a key cut into shape is still what it was. */
import { redactLabel } from '../../otel.js';

const NAME = /^[A-Za-z][A-Za-z0-9_.:-]{0,127}$/;
/** Model ids may also hold a slash, as in `vendor/model`. */
const MODEL = /^(?!.*\/\/)[A-Za-z][A-Za-z0-9_.:/-]{0,127}$/;
const ROUTE_PARAMETER = /^(?::[A-Za-z][A-Za-z0-9_]{0,63}[?*+]?|\{[A-Za-z][A-Za-z0-9_]{0,63}\}|\*|)$/;

/** Long digit runs and long mixed runs are ids and keys, not words. A date in a model name passes. */
function looksRandom(part: string): boolean {
  if (/^\d+$/.test(part)) return part.length > 8;
  return part.length >= 24 || (part.length >= 10 && /\d/.test(part));
}

function label(value: unknown, pattern: RegExp): string | undefined {
  if (typeof value !== 'string' || !pattern.test(value)) return undefined;
  if (value.split(/[_.:/-]/).some(looksRandom)) return undefined;
  return redactLabel({ text: value }) === value ? value : undefined;
}

export function safeName(value: unknown): string | undefined {
  return label(value, NAME);
}

export function safeModel(value: unknown): string | undefined {
  return label(value, MODEL);
}

/** A router's pattern such as `/runs/:id`. A real path or a query string does not pass. */
export function safeRoute(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > 256 || !value.startsWith('/')) return undefined;
  const fits = value.split('/').every(segment => ROUTE_PARAMETER.test(segment) || safeName(segment) !== undefined);
  return fits ? value : undefined;
}
