import { runMemoryMigrations } from './schema.js';
import type { MemorySqliteDb } from './sqlite.js';
import { invalid } from './validation.js';

const DEFAULTS = {
  recallEnabled: true, recallItems: 6, recallBytes: 6144, profileBytes: 2048,
  tidyIntervalHours: 24, pruneEnabled: true, pruneLessons: true, pruneInferred: true, mergeDuplicates: true,
  purgeReplaced: true, emptyTrash: true, enforceCaps: true,
  lessonRetentionDays: 60, missingToolDays: 7, inferredRetentionDays: 90,
  replacedRetentionDays: 30, trashRetentionDays: 30, tableBytes: 50_000_000, tableRows: 50_000,
  shareLessons: false, shareProcedures: false,
};

export type MemorySettings = typeof DEFAULTS;
export type MemorySettingsPatch = Partial<MemorySettings>;

const ORDINARY = ['recallEnabled', 'recallItems', 'recallBytes', 'profileBytes'] as const;
type Limits = { readonly min: number; readonly max: number };
const RANGES: Partial<Record<keyof MemorySettings, Limits>> = {
  recallItems: { min: 1, max: 12 }, recallBytes: { min: 256, max: 32_768 }, profileBytes: { min: 64, max: 8192 },
  tableBytes: { min: 1024, max: 1_000_000_000 }, tableRows: { min: 1, max: 1_000_000 },
};

export function ordinarySetting(key: string): boolean {
  return ORDINARY.some(name => name === key);
}

function valueFor(key: keyof MemorySettings, value: unknown): boolean | number {
  const expected = DEFAULTS[key];
  if (typeof expected === 'boolean') {
    if (typeof value !== 'boolean') return invalid(`${key} must be true or false.`);
    return value;
  }
  const { min, max } = RANGES[key] ?? { min: 1, max: 3650 };
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) {
    return invalid(`${key} must be an integer from ${min} to ${max}.`);
  }
  return value;
}

export function validateSettings(input: unknown): MemorySettingsPatch {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return invalid('Settings changes must be an object.');
  const values = Object.entries(input).map(([key, value]) => {
    if (!Object.hasOwn(DEFAULTS, key)) return invalid(`Unknown memory setting "${key}".`);
    return [key, valueFor(key as keyof MemorySettings, value)];
  });
  return Object.fromEntries(values) as MemorySettingsPatch;
}

export function createMemorySettings(db: MemorySqliteDb) {
  runMemoryMigrations(db, [{
    id: 5,
    run(connection) {
      connection.exec(`CREATE TABLE mem_settings (
        settings_key INTEGER PRIMARY KEY CHECK (settings_key = 1),
        settings TEXT NOT NULL
      ) STRICT`);
    },
  }]);
  const read = db.prepare<[], { settings: string }>('SELECT settings FROM mem_settings WHERE settings_key = 1');
  const write = db.prepare<[string]>(`INSERT INTO mem_settings(settings_key, settings) VALUES(1, ?)
    ON CONFLICT(settings_key) DO UPDATE SET settings = excluded.settings`);
  function get(): MemorySettings {
    const row = read.get();
    return { ...DEFAULTS, ...(row && validateSettings(JSON.parse(row.settings))) };
  }
  return {
    get,
    update(patch: MemorySettingsPatch, revision?: string): MemorySettings {
      const accepted = validateSettings(patch);
      return db.transaction(() => {
        const current = get();
        if (revision !== undefined && JSON.stringify(current) !== revision) {
          invalid('Memory settings changed while awaiting approval. Review the changes again.');
        }
        const next = { ...current, ...accepted };
        write.run(JSON.stringify(next));
        return next;
      }).immediate();
    },
  };
}

export type MemorySettingsStore = ReturnType<typeof createMemorySettings>;
