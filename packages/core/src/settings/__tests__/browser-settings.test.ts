import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect, it } from 'vitest';
import { createBrowserSettings, type BrowserBackendField } from '../browser-settings.js';
import { createSqliteOwnerSettings } from '../sqlite.js';

const scope = { ownerId: 'owner', workspaceId: 'workspace' };
const defaults = { backendPluginId: 'initial', sites: {}, stopped: false };
const stopped = { ...defaults, sites: { 'https://example.test': 'block' as const }, stopped: true };
const fields: BrowserBackendField[] = [
  { name: 'path', label: 'Path', kind: 'string', required: true },
  { name: 'mode', label: 'Mode', kind: 'enum', values: ['first', 'second'], default: 'first' },
];
const backend = { ...scope, backendPluginId: 'alternate', fields };

function fixture(db: DatabaseSync) {
  const store = createSqliteOwnerSettings({ db });
  return { store, browser: createBrowserSettings({ store, defaultBackendPluginId: defaults.backendPluginId }) };
}

it('persists values after reopening and keeps owners, workspaces and keys independent', () => {
  const directory = mkdtempSync(join(tmpdir(), 'owner-settings-'));
  const path = join(directory, 'settings.sqlite');
  try {
    {
      using db = new DatabaseSync(path);
      const { store, browser } = fixture(db);
      expect(browser.get(scope)).toEqual(defaults);
      browser.set({ ...scope, value: stopped });
      store.set({ ...scope, key: 'other', value: null });
    }
    using db = new DatabaseSync(path);
    const { browser, store } = fixture(db);
    expect(browser.get(scope)).toEqual(stopped);
    expect(store.get({ ...scope, key: 'other' })).toBeNull();
    expect(browser.get({ ...scope, ownerId: 'other' })).toEqual(defaults);
    expect(browser.get({ ...scope, workspaceId: 'other' })).toEqual(defaults);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

it('fails closed for corrupt rows, invalid shapes and unavailable storage', () => {
  const db = new DatabaseSync(':memory:');
  try {
    const { store, browser } = fixture(db);
    store.set({ ...scope, key: 'browser', value: { ...stopped, stopped: null } });
    expect(() => browser.get(scope)).toThrow(expect.objectContaining({ code: 'unavailable' }));
    expect(() => browser.switchBackend(backend)).toThrow(expect.objectContaining({ code: 'unavailable' }));
    db.exec("UPDATE owner_settings SET value_json = '{' WHERE key = 'browser'");
    expect(() => browser.get(scope)).toThrow(expect.objectContaining({ code: 'unavailable' }));
    expect(() => browser.set({ ...scope, value: { ...stopped, sites: Object.fromEntries(
      Array.from({ length: 501 }, (_, index) => ['https://site' + index + '.test', 'block']),
    ) } })).toThrow(expect.objectContaining({ code: 'invalid_input' }));
  } finally {
    db.close();
  }
  const store = { get: () => { throw new Error('database unavailable'); }, set() {}, transaction: () => { throw new Error('database unavailable'); } };
  const browser = createBrowserSettings({ store, defaultBackendPluginId: null });
  expect(() => browser.get(scope)).toThrow(expect.objectContaining({ code: 'unavailable' }));
});

it('validates declared options, preserves owner text on enum edits and keeps the stop-all latch', () => {
  using db = new DatabaseSync(':memory:');
  const { browser } = fixture(db);
  browser.set({ ...scope, value: stopped });
  expect(() => browser.switchBackend(backend)).toThrow(expect.objectContaining({ code: 'invalid_input' }));
  expect(() => browser.switchBackend({ ...backend, values: { path: '/other' } })).toThrow(expect.objectContaining({ code: 'forbidden' }));
  expect(() => browser.switchBackend({ ...backend, canEditText: true, values: { path: '/owner', mode: 'invalid' } }))
    .toThrow(expect.objectContaining({ code: 'invalid_input' }));
  expect(browser.get(scope)).toEqual(stopped);
  expect(browser.switchBackend({ ...backend, canEditText: true, values: { path: '/owner', mode: '' } }))
    .toEqual({ ...stopped, backendPluginId: 'alternate' });
  expect(browser.getBackendValues(backend)).toEqual({ path: '/owner', mode: 'first' });
  browser.switchBackend({ ...backend, values: { mode: 'second' } });
  expect(browser.getBackendValues(backend)).toEqual({ path: '/owner', mode: 'second' });
  expect(browser.switchBackend({ ...scope, backendPluginId: null })).toEqual({ ...stopped, backendPluginId: null });
});

it('rolls back backend options when the selection write fails', () => {
  using db = new DatabaseSync(':memory:');
  const { browser } = fixture(db);
  browser.set({ ...scope, value: stopped });
  db.exec(`CREATE TRIGGER reject_selection BEFORE UPDATE ON owner_settings WHEN NEW.key = 'browser'
    BEGIN SELECT RAISE(ABORT, 'forced failure'); END`);
  expect(() => browser.switchBackend({ ...backend, canEditText: true, values: { path: '/owner' } }))
    .toThrow(expect.objectContaining({ code: 'unavailable' }));
  expect(browser.getBackendValues(backend)).toEqual({});
  expect(browser.get(scope)).toEqual(stopped);
});
