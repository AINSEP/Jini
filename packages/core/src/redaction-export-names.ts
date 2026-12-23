/** @file What may leave this computer as a name. Text that does not look like a fixed label from code
 * is left out whole, never cleaned up: a prompt, an address or a key cut into shape is still what it
 * was. One rule for every exporter and adapter. A request, a route pattern and a host have their own
 * functions, so that a caller says which it expects and no other value gets the wider shape. */
import { redactSecrets } from './redact.js';
import { redactErrorText } from './redaction-error-text.js';

export interface ExportNameOptions {
  /** Values the host knows to be secret. */
  readonly exactSecrets?: ReadonlyArray<string | undefined | null> | undefined;
}

const NAME = /^[A-Za-z][A-Za-z0-9_.:-]{0,127}$/;
/** Model ids may also hold a slash, as in `vendor/model`. */
const MODEL = /^(?!.*\/\/)[A-Za-z][A-Za-z0-9_.:/-]{0,127}$/;
const ROUTE_PARAMETER = /^(?::[A-Za-z][A-Za-z0-9_]{0,63}[?*+]?|\{\*?[A-Za-z][A-Za-z0-9_]{0,63}\}|\*(?:[A-Za-z][A-Za-z0-9_]{0,63})?|)$/;
/** A numbered address, which is not a name: four short numbers, or bracketed IPv6. */
const NUMBERED_HOST = /^(?:(?:\d{1,3}\.){3}\d{1,3}|\[[0-9A-Fa-f:]{2,45}\])$/;
const REQUEST = /^(?:GET|HEAD|POST|PUT|PATCH|DELETE|OPTIONS|CONNECT|TRACE) (.+)$/;

/** Long digit runs and long mixed runs are ids and keys, not words. A date in a model name passes. */
function looksRandom(part: string): boolean {
  if (/^\d+$/.test(part)) return part.length > 8;
  return part.length >= 24 || (part.length >= 10 && /\d/.test(part));
}

function label(value: unknown, pattern: RegExp, { exactSecrets = [] }: ExportNameOptions): string | undefined {
  if (typeof value !== 'string' || !pattern.test(value)) return undefined;
  if (value.split(/[_.:/-]/).some(looksRandom)) return undefined;
  return redactSecrets({ input: value }, { exactSecrets }) === value ? value : undefined;
}

/** A name from code, such as an operation, error type or code, job or tool. No spaces or slashes. */
export function exportSafeName(value: unknown, options: ExportNameOptions = {}): string | undefined {
  return label(value, NAME, options);
}

export function exportSafeModel(value: unknown, options: ExportNameOptions = {}): string | undefined {
  return label(value, MODEL, options);
}

/** A router's pattern such as `/runs/:id`. A query string, or a path into a user folder, does not pass. */
export function exportSafeRoute(value: unknown, options: ExportNameOptions = {}): string | undefined {
  if (typeof value !== 'string' || value.length > 256 || !value.startsWith('/')) return undefined;
  if (redactErrorText({ text: value }, { exactSecrets: options.exactSecrets }) !== value) return undefined;
  const fits = value.split('/').every(segment => ROUTE_PARAMETER.test(segment) || exportSafeName(segment, options) !== undefined);
  return fits ? value : undefined;
}

/** The host a request went to: a host name or a numbered address. */
export function exportSafeHost(value: unknown, options: ExportNameOptions = {}): string | undefined {
  if (typeof value !== 'string' || !NUMBERED_HOST.test(value)) return exportSafeName(value, options);
  return redactSecrets({ input: value }, { exactSecrets: options.exactSecrets ?? [] }) === value ? value : undefined;
}

/** A request method and then a route pattern or a host, such as `GET /runs/:id`. */
export function exportSafeRequestName(value: unknown, options: ExportNameOptions = {}): string | undefined {
  const target = typeof value === 'string' ? REQUEST.exec(value)?.[1] : undefined;
  if (target === undefined) return undefined;
  return (exportSafeRoute(target, options) ?? exportSafeHost(target, options)) === undefined ? undefined : value as string;
}
