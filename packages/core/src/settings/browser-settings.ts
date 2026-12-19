import { isNonArrayRecord } from '../records.js';
import type { OwnerSettingsAccess, OwnerSettingsScope, OwnerSettingsStore } from './owner-settings.js';

export interface BrowserSettings {
  readonly backendPluginId: string | null;
  readonly sites: Readonly<Record<string, 'read' | 'block'>>;
  readonly stopped: boolean;
}

export type BrowserBackendField = {
  readonly name: string;
  readonly label: string;
  readonly kind: 'string' | 'enum';
  readonly required?: boolean;
  readonly default?: string;
  readonly values?: readonly string[];
};

export interface BrowserBackendSelection extends OwnerSettingsScope {
  readonly backendPluginId: string | null;
  readonly fields?: readonly BrowserBackendField[];
  /** Omit to revalidate existing values without changing them. */
  readonly values?: unknown;
  /** Trusted host authorization. Restricted callers may only edit enumerated fields. */
  readonly canEditText?: boolean;
}

export interface BrowserSettingsStore {
  get(scope: OwnerSettingsScope): BrowserSettings;
  set(input: OwnerSettingsScope & { readonly value: BrowserSettings }): void;
  getBackendValues(input: OwnerSettingsScope & { readonly backendPluginId: string }): Record<string, string>;
  switchBackend(input: BrowserBackendSelection): BrowserSettings;
}

export class BrowserSettingsAccessError extends Error {
  constructor(readonly code: 'unavailable' | 'invalid_input' | 'forbidden') {
    super({ unavailable: 'Browser settings unavailable.', invalid_input: 'Invalid browser settings.', forbidden: 'Only the owner may edit text fields.' }[code]);
    this.name = 'BrowserSettingsAccessError';
  }
}

const selectedKey = 'browser';

function backendKey(id: string): string {
  return 'browser.backend:' + id;
}

function access<T>(run: () => T): T {
  try {
    return run();
  } catch (error) {
    // Preserve recognized validation failures and withhold database details and option values.
    if (error instanceof BrowserSettingsAccessError) throw error;
    throw new BrowserSettingsAccessError('unavailable');
  }
}

function readBrowser(settings: OwnerSettingsAccess, { ownerId, workspaceId }: OwnerSettingsScope, defaults: BrowserSettings): BrowserSettings {
  const stored = settings.get({ ownerId, workspaceId, key: selectedKey });
  // A malformed row may contain an active stop-all latch, so only absence uses defaults.
  return stored === undefined ? structuredClone(defaults) : parseBrowserSettings(stored);
}

function readBackend(settings: OwnerSettingsAccess, { ownerId, workspaceId }: OwnerSettingsScope, id: string): Record<string, string> {
  const stored = settings.get({ ownerId, workspaceId, key: backendKey(id) });
  return stored === undefined ? {} : parseBackendValues(stored);
}

function isBackendId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 256;
}

function parseBackendId(value: unknown): string {
  if (!isBackendId(value)) throw new BrowserSettingsAccessError('invalid_input');
  return value;
}

function parseSelectionId(value: unknown): string | null {
  return value === null ? null : parseBackendId(value);
}

function parseSites(value: unknown): BrowserSettings['sites'] {
  const input = { value };
  if (!isNonArrayRecord(input)) throw new TypeError('Invalid browser site settings.');
  const entries = Object.entries(input.value);
  // Bound the site rules and validate them before they can be mistaken for an allowed origin.
  if (entries.length > 500 || !entries.every(validSiteRule)) {
    throw new TypeError('Invalid browser site settings.');
  }
  return Object.fromEntries(entries);
}

function validSiteRule(entry: [string, unknown]): entry is [string, 'read' | 'block'] {
  const [origin, mode] = entry;
  return origin.length > 0 && origin.length <= 512 && (mode === 'read' || mode === 'block');
}

function parseBrowserSettings(value: unknown): BrowserSettings {
  const input = { value };
  if (!isNonArrayRecord(input)) throw new TypeError('Invalid browser settings.');
  const { backendPluginId, sites, stopped } = input.value;
  // Require the full shape, including an explicit boolean latch, before returning stored settings.
  if (Object.keys(input.value).length !== 3 || (backendPluginId !== null && !isBackendId(backendPluginId)) || typeof stopped !== 'boolean') {
    throw new TypeError('Invalid browser settings.');
  }
  return { backendPluginId, sites: parseSites(sites), stopped };
}

function parseBackendValues(value: unknown): Record<string, string> {
  const input = { value };
  if (!isNonArrayRecord(input)) throw new TypeError('Invalid backend values.');
  const entries = Object.entries(input.value);
  // Options are text and remain bounded even when read from persisted host data.
  if (!entries.every((entry): entry is [string, string] => typeof entry[1] === 'string' && entry[1].length <= 1024)) {
    throw new TypeError('Invalid backend values.');
  }
  return Object.fromEntries(entries);
}

function validateInput<T>(parse: (value: unknown) => T, value: unknown): T {
  try {
    return parse(value);
  } catch {
    // Distinguish caller input failures from unreadable stored data.
    throw new BrowserSettingsAccessError('invalid_input');
  }
}

function backendFieldValue(field: BrowserBackendField, raw: Record<string, string>): string | undefined {
  // Treat empty text as unset so a declared default can take effect.
  const value = (Object.hasOwn(raw, field.name) ? raw[field.name] : undefined) || field.default;
  if (value === undefined && field.required) throw new BrowserSettingsAccessError('invalid_input');
  if (value !== undefined && field.values && !field.values.includes(value)) {
    throw new BrowserSettingsAccessError('invalid_input');
  }
  return value;
}

function applyBackendFields(fields: readonly BrowserBackendField[], raw: Record<string, string>): Record<string, string> {
  const entries: [string, string][] = [];
  for (const field of fields) {
    const value = backendFieldValue(field, raw);
    if (value !== undefined) entries.push([field.name, value]);
  }
  return Object.fromEntries(entries);
}

function saveSelectionValues(settings: OwnerSettingsAccess, input: BrowserBackendSelection, id: string): void {
  const { fields, values, canEditText } = input;
  if (!fields) {
    // A host may switch without options; explicit values need a field declaration to validate.
    if (values !== undefined) throw new BrowserSettingsAccessError('invalid_input');
    return;
  }
  if (values === undefined) {
    applyBackendFields(fields, readBackend(settings, input, id));
    return;
  }
  const supplied = validateInput(parseBackendValues, values);
  if (!canEditText && Object.keys(supplied).some(name => !fields.some(field => field.kind === 'enum' && field.name === name))) {
    throw new BrowserSettingsAccessError('forbidden');
  }
  const raw = canEditText ? supplied : { ...readBackend(settings, input, id), ...supplied };
  settings.set({ ownerId: input.ownerId, workspaceId: input.workspaceId, key: backendKey(id), value: applyBackendFields(fields, raw) });
}

/** Fail closed on invalid persisted settings, and switch backends without altering the stop latch.
 * The host supplies the initial backend and authorizes caller scope and settings writes.
 */
export function createBrowserSettings({ store, defaultBackendPluginId }: {
  store: OwnerSettingsStore;
  defaultBackendPluginId: string | null;
}): BrowserSettingsStore {
  const defaults = validateInput(parseBrowserSettings, { backendPluginId: defaultBackendPluginId, sites: {}, stopped: false });
  return {
    get: scope => access(() => readBrowser(store, scope, defaults)),
    set: ({ ownerId, workspaceId, value }) => access(() =>
      store.set({ ownerId, workspaceId, key: selectedKey, value: validateInput(parseBrowserSettings, value) })),
    getBackendValues: input => access(() => readBackend(store, input, parseBackendId(input.backendPluginId))),
    switchBackend: input => access(() => store.transaction(settings => switchSelection({ settings, input, defaults }))),
  };
}

function switchSelection({ settings, input, defaults }: {
  settings: OwnerSettingsAccess;
  input: BrowserBackendSelection;
  defaults: BrowserSettings;
}): BrowserSettings {
  const selected = parseSelectionId(input.backendPluginId);
  const { ownerId, workspaceId } = input;
  const scope = { ownerId, workspaceId };
  const current = readBrowser(settings, scope, defaults);
  // A disabled backend has no configuration row to update.
  if (selected !== null) saveSelectionValues(settings, input, selected);
  const value = { ...current, backendPluginId: selected };
  settings.set({ ...scope, key: selectedKey, value });
  return value;
}
