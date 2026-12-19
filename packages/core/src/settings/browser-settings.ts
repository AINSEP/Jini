import { z } from 'zod';
import type { OwnerSettingsAccess, OwnerSettingsScope, OwnerSettingsStore } from './owner-settings.js';

const pluginId = z.string().min(1).max(256);
const browserSettings = z.strictObject({
  backendPluginId: pluginId.nullable(),
  sites: z.record(z.string().min(1).max(512), z.enum(['read', 'block']))
    .refine(sites => Object.keys(sites).length <= 500, 'At most 500 site rules'),
  stopped: z.boolean(),
});
const backendValues = z.record(z.string(), z.string().max(1024));

export type BrowserSettings = z.infer<typeof browserSettings>;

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

function readBrowser(settings: OwnerSettingsAccess, scope: OwnerSettingsScope, defaults: BrowserSettings): BrowserSettings {
  const stored = settings.get({ ...scope, key: selectedKey });
  // A malformed row may contain an active stop-all latch, so only absence uses defaults.
  return stored === undefined ? structuredClone(defaults) : browserSettings.parse(stored);
}

function readBackend(settings: OwnerSettingsAccess, scope: OwnerSettingsScope, id: string): Record<string, string> {
  const stored = settings.get({ ...scope, key: backendKey(id) });
  return stored === undefined ? {} : backendValues.parse(stored);
}

function parseInput<T>(schema: z.ZodType<T>, value: unknown): T {
  const checked = schema.safeParse(value);
  if (!checked.success) throw new BrowserSettingsAccessError('invalid_input');
  return checked.data;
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
  const supplied = parseInput(backendValues, values);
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
  const defaults = parseInput(browserSettings, { backendPluginId: defaultBackendPluginId, sites: {}, stopped: false });
  return {
    get: scope => access(() => readBrowser(store, scope, defaults)),
    set: ({ ownerId, workspaceId, value }) => access(() =>
      store.set({ ownerId, workspaceId, key: selectedKey, value: parseInput(browserSettings, value) })),
    getBackendValues: input => access(() => readBackend(store, input, parseInput(pluginId, input.backendPluginId))),
    switchBackend: input => access(() => store.transaction(settings => switchSelection({ settings, input, defaults }))),
  };
}

function switchSelection({ settings, input, defaults }: {
  settings: OwnerSettingsAccess;
  input: BrowserBackendSelection;
  defaults: BrowserSettings;
}): BrowserSettings {
  const selected = parseInput(pluginId.nullable(), input.backendPluginId);
  const { ownerId, workspaceId } = input;
  const scope = { ownerId, workspaceId };
  const current = readBrowser(settings, scope, defaults);
  // A disabled backend has no configuration row to update.
  if (selected !== null) saveSelectionValues(settings, input, selected);
  const value = { ...current, backendPluginId: selected };
  settings.set({ ...scope, key: selectedKey, value });
  return value;
}
