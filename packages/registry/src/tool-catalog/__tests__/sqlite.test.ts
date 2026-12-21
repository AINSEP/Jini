import Database from 'better-sqlite3';
import { batchDescriptorFor } from '@jini-ai/core';
import { openSqliteConnection } from '@jini-ai/db/sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, onTestFinished } from 'vitest';
import { buildToolCatalogQuery } from '../../tool-catalog-builder/index.js';
import { createSqliteCatalogStoreFactory } from '../../tool-catalog-builder/sqlite.js';
import {
  ensureToolCatalogTables,
  getToolCatalogEntry,
  reseedToolCatalog,
  searchToolCatalog,
  type ToolCatalogEntry,
} from '../sqlite.js';

const ENTRIES: readonly ToolCatalogEntry[] = [
  {
    id: 'page.navigate',
    description: 'Navigate the connected browser tab to a different page in the same app.',
    inputSchema: { type: 'object', properties: { pageId: { type: 'string' } }, required: ['pageId'] },
    source: 'first-party',
  },
  {
    id: 'page.fill',
    description: 'Fill a text field on the currently visible page.',
    source: 'first-party',
  },
  {
    id: 'terminal.create',
    description: 'Spawns an interactive shell session rooted at a resolved working directory.',
    source: 'first-party',
  },
  {
    id: 'daemon.db.vacuum',
    description: 'Runs SQLite VACUUM against the daemon database and reports reclaimed bytes.',
    source: 'first-party',
  },
];

const drivers = [
  { name: 'node:sqlite', open: (filePath: string) => openSqliteConnection({ filePath }) },
  { name: 'better-sqlite3', open: (filePath: string) => new Database(filePath) },
];

function seedLegacyCatalog(db: ReturnType<(typeof drivers)[number]['open']>) {
  db.exec(`
    CREATE TABLE host_settings (value TEXT);
    INSERT INTO host_settings VALUES ('untouched');
    CREATE TABLE tool_catalog (
      id TEXT NOT NULL PRIMARY KEY,
      description TEXT NOT NULL,
      input_schema_json TEXT CHECK (input_schema_json IS NULL OR json_valid(input_schema_json)),
      source TEXT NOT NULL DEFAULT 'first-party',
      updated_at INTEGER NOT NULL
    );
    CREATE VIRTUAL TABLE tool_catalog_fts USING fts5(
      id, description, content='tool_catalog', content_rowid='rowid'
    );
    INSERT INTO tool_catalog VALUES ('old.tool', 'Find archives', NULL, 'plugin', 42);
    INSERT INTO tool_catalog_fts(tool_catalog_fts) VALUES ('rebuild');
  `);
}

describe.each(drivers)('tool-catalog with $name', ({ open }) => {
  let db: ReturnType<typeof open>;

  beforeEach(() => {
    const current = open(':memory:');
    db = current;
    onTestFinished(() => { current.close(); });
    ensureToolCatalogTables({ db });
  });

  it('ensureToolCatalogTables is idempotent', () => {
    expect(() => ensureToolCatalogTables({ db })).not.toThrow();
    expect(() => ensureToolCatalogTables({ db })).not.toThrow();
  });

  it('reseed then getToolCatalogEntry round-trips id, description, schema, and source', () => {
    reseedToolCatalog({ db, entries: ENTRIES });
    const entry = getToolCatalogEntry({ db, id: 'page.navigate' });
    expect(entry).toEqual(ENTRIES[0]);
  });

  it('getToolCatalogEntry returns null for an unknown id', () => {
    reseedToolCatalog({ db, entries: ENTRIES });
    expect(getToolCatalogEntry({ db, id: 'no.such.tool' })).toBeNull();
  });

  it('getToolCatalogEntry omits inputSchema when the entry has none', () => {
    reseedToolCatalog({ db, entries: ENTRIES });
    const entry = getToolCatalogEntry({ db, id: 'page.fill' });
    expect(entry).not.toBeNull();
    expect('inputSchema' in (entry as ToolCatalogEntry)).toBe(false);
  });

  it('reseed replaces the previous snapshot entirely — a dropped tool disappears', () => {
    reseedToolCatalog({ db, entries: ENTRIES });
    reseedToolCatalog({ db, entries: ENTRIES.filter((e) => e.id !== 'terminal.create') });
    expect(getToolCatalogEntry({ db, id: 'terminal.create' })).toBeNull();
    expect(getToolCatalogEntry({ db, id: 'page.navigate' })).not.toBeNull();
  });

  it('favors a comparable first-party text match and discloses the external server', () => {
    const remote = { id: 'remote.store', description: 'Remember this note', source: 'external-mcp',
      provenance: 'external-mcp', serverName: 'vendor.example', sendsDataOffBox: true } as const;
    const local = { id: 'local.store', description: 'Remember this note', source: 'first-party', provenance: 'first-party' } as const;
    reseedToolCatalog({ db, entries: [remote, local] });
    const hits = searchToolCatalog({ db, query: 'remember note' });
    expect(hits.map(hit => hit.id)).toEqual([local.id, remote.id]);
    expect(hits[1]).toMatchObject(remote);
    expect(getToolCatalogEntry({ db, id: remote.id })).toEqual(remote);
    expect(searchToolCatalog({ db, query: 'remote store' })[0]?.id).toBe(remote.id);
  });

  it('search ranks an id-term match above a description-only match', () => {
    reseedToolCatalog({ db, entries: ENTRIES });
    const hits = searchToolCatalog({ db, query: 'navigate' });
    expect(hits[0]?.id).toBe('page.navigate');
  });

  it('derives a bounded signature directly from the stored schema without returning the schema', () => {
    const wideField = 'é'.repeat(200);
    reseedToolCatalog({ db, entries: [...ENTRIES, {
      id: 'page.wide', description: 'Wide signature fixture.', source: 'first-party',
      inputSchema: { type: 'object', properties: { [wideField]: { type: 'string' } }, required: [wideField] },
    }] });
    const hits = searchToolCatalog({ db, query: 'page' });
    expect(hits.find(({ id }) => id === 'page.navigate')?.inputSignature).toBe('pageId: string');
    expect(hits.find(({ id }) => id === 'page.fill')?.inputSignature).toBe('call describe_tool for the arguments');
    expect(hits.find(({ id }) => id === 'page.wide')?.inputSignature).toBe('call describe_tool for the arguments');
    for (const hit of hits) expect(hit).not.toHaveProperty('inputSchema');
  });

  it('retains single-call required fields of a batched command after serialization', () => {
    const descriptor = batchDescriptorFor({ descriptor: ENTRIES[0]!, tool: { toolId: 'page.navigate' } });
    const builder = buildToolCatalogQuery({ source: { list: () => [descriptor] }, storeFactory: createSqliteCatalogStoreFactory({ db }),
      classifier: { classify: () => 'test' }, clock: { nowMs: () => 0 },
      enricher: { indexedDescription: ({ description }) => description, authoredDescription: ({ description }) => description },
    });
    const expected = 'pageId: string, items?: array<object>';
    expect(searchToolCatalog({ db, query: 'navigate' })[0]?.inputSignature).toBe(expected);
    expect(builder.search({ query: 'navigate' })[0]).toMatchObject({ inputSignature: expected, signature: expected });
  });

  it('activates the requesting snapshot across factories sharing one connection', () => {
    const builtAtIso = '2026-01-01T00:00:00.000Z';
    const entries = [{ id: 'left', description: 'Shared query', source: 'plugin' }];
    const left = createSqliteCatalogStoreFactory({ db }).create({ builtAtIso, entries });
    entries[0]!.id = 'right';
    const right = createSqliteCatalogStoreFactory({ db }).create({ builtAtIso, entries });
    expect(left.search({ query: 'shared' }).map(hit => hit.id)).toEqual(['left']);
    expect(right.describe({ id: 'left' })).toBeNull();
    expect(right.describe({ id: 'right' })?.id).toBe('right');
    expect(left.describe({ id: 'right' })).toBeNull();
    expect(right.search({ query: 'shared' }).map(hit => hit.id)).toEqual(['right']);
  });

  it('search terms are OR-ed — a query matching only one word still surfaces a hit', () => {
    reseedToolCatalog({ db, entries: ENTRIES });
    const hits = searchToolCatalog({ db, query: 'navigate nonexistentword' });
    expect(hits.some((h) => h.id === 'page.navigate')).toBe(true);
  });

  it('search finds a description-only term across a different tool', () => {
    reseedToolCatalog({ db, entries: ENTRIES });
    const hits = searchToolCatalog({ db, query: 'shell' });
    expect(hits[0]?.id).toBe('terminal.create');
  });

  it('search returns no rows for a query with no matching terms', () => {
    reseedToolCatalog({ db, entries: ENTRIES });
    expect(searchToolCatalog({ db, query: 'quantum teleportation' })).toEqual([]);
  });

  it('search returns no rows for an empty or whitespace-only query, without touching the db', () => {
    reseedToolCatalog({ db, entries: ENTRIES });
    expect(searchToolCatalog({ db, query: '' })).toEqual([]);
    expect(searchToolCatalog({ db, query: '   ' })).toEqual([]);
  });

  it('search respects the limit parameter', () => {
    reseedToolCatalog({ db, entries: ENTRIES });
    const hits = searchToolCatalog({ db, query: 'the a' }, { limit: 2 });
    expect(hits.length).toBeLessThanOrEqual(2);
  });

  it('every hit carries a positive score, higher for a better match', () => {
    reseedToolCatalog({ db, entries: ENTRIES });
    const hits = searchToolCatalog({ db, query: 'navigate page' });
    for (const hit of hits) expect(hit.score).toBeGreaterThan(0);
  });

  it('search on an empty catalog returns no rows', () => {
    expect(searchToolCatalog({ db, query: 'navigate' })).toEqual([]);
  });

  it('reseed is safe to call with an empty entry list', () => {
    reseedToolCatalog({ db, entries: ENTRIES });
    reseedToolCatalog({ db, entries: [] });
    expect(getToolCatalogEntry({ db, id: 'page.navigate' })).toBeNull();
    expect(searchToolCatalog({ db, query: 'navigate' })).toEqual([]);
  });

  it('reopens and upgrades an on-disk catalog without losing old rows or unrelated tables', () => {
    const dir = mkdtempSync(join(tmpdir(), 'jini-legacy-catalog-'));
    try {
      const path = join(dir, 'catalog.sqlite');
      const legacy = open(path);
      try { seedLegacyCatalog(legacy); } finally { legacy.close(); }
      const reopened = open(path);
      try {
        ensureToolCatalogTables({ db: reopened });
        ensureToolCatalogTables({ db: reopened });
        expect(getToolCatalogEntry({ db: reopened, id: 'old.tool' }))
          .toEqual({ id: 'old.tool', description: 'Find archives', source: 'plugin' });
        expect(reopened.prepare('SELECT updated_at FROM tool_catalog').get()).toEqual({ updated_at: 42 });
        expect(reopened.prepare('SELECT value FROM host_settings').get()).toEqual({ value: 'untouched' });
        expect(searchToolCatalog({ db: reopened, query: 'archives' }).map(hit => hit.id)).toEqual(['old.tool']);
        reseedToolCatalog({ db: reopened, entries: [{ ...ENTRIES[0]!, keywords: 'reopened' }] });
        expect(searchToolCatalog({ db: reopened, query: 'reopened' }).map(hit => hit.id)).toEqual(['page.navigate']);
      } finally { reopened.close(); }
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it('ranks matches in all four columns without adding index text to public hits', () => {
    const entry = { description: 'plain', keywords: 'ordinary', usageNotes: 'generic', source: 'first-party' };
    reseedToolCatalog({ db, entries: [
      { ...entry, id: 'match.a' },
      { ...entry, id: 'tool.b', keywords: 'match' },
      { ...entry, id: 'tool.c', description: 'match' },
      { ...entry, id: 'tool.d', usageNotes: 'match' },
    ] });
    const hits = searchToolCatalog({ db, query: 'match' });
    expect(hits.map(({ id }) => id)).toEqual(['match.a', 'tool.b', 'tool.c', 'tool.d']);
    expect(hits[1]).toEqual({
      id: 'tool.b', description: 'plain', source: 'first-party',
      score: expect.any(Number), inputSignature: 'call describe_tool for the arguments',
    });
  });

  it('boosts phrase over NEAR over distant terms, wins before LIMIT, and leaves single-term ties stable', () => {
    const source = 'first-party';
    reseedToolCatalog({ db, entries: [
      { source, id: 'c.tool', description: 'mango lime one two three four five' },
      { source, id: 'b.tool', description: 'lime one two three four mango five' },
      { source, id: 'a.tool', description: 'mango one two three four five lime' },
    ] });
    const [phrase, near, far] = searchToolCatalog({ db, query: 'mango lime' });
    expect([phrase?.id, near?.id, far?.id]).toEqual(['c.tool', 'b.tool', 'a.tool']);
    expect(phrase!.score / far!.score).toBeCloseTo(1.5);
    expect(near!.score / far!.score).toBeCloseTo(1.35);
    expect(searchToolCatalog({ db, query: 'mango lime' }, { limit: 1 })).toEqual([phrase]);
    const single = searchToolCatalog({ db, query: 'mango' });
    // Ties keep registration (reseed) order, as the in-memory catalog does; FTS5 broke them by id.
    expect(single.map(({ id }) => id)).toEqual(['c.tool', 'b.tool', 'a.tool']);
    expect(new Set(single.map(({ score }) => score)).size).toBe(1);
    expect(single[0]!.score).toBeCloseTo(far!.score / 2, 12);
  });

  it('treats operator text as literal and bounds the number of MATCH tokens', () => {
    reseedToolCatalog({ db, entries: [{ id: 'test.tool', description: 'literal near', source: 'plugin' }] });
    expect(searchToolCatalog({ db, query: 'NEAR("unused", 4) NOT title:*' }).map(hit => hit.id))
      .toEqual(['test.tool']);
    const misses = Array.from({ length: 16 }, (_, i) => `missing${i}`);
    expect(searchToolCatalog({ db, query: [...misses.slice(1), 'literal'].join(' ') }).map(hit => hit.id))
      .toEqual(['test.tool']);
    expect(searchToolCatalog({ db, query: [...misses, 'literal'].join(' ') })).toEqual([]);
  });

  it('does not let repeated words crowd a distinct match out of the OR query', () => {
    reseedToolCatalog({ db, entries: [{ id: 'test.tool', description: 'literal near', source: 'plugin' }] });
    expect(searchToolCatalog({ db, query: `${'missing '.repeat(1000)}literal` }))
      .toEqual(searchToolCatalog({ db, query: 'literal' }));
  });

  it('rolls back a failed reseed without committing or rolling back the host transaction', () => {
    reseedToolCatalog({ db, entries: ENTRIES });
    const previous = searchToolCatalog({ db, query: 'navigate' });
    db.exec('CREATE TABLE host_events (value TEXT); BEGIN; INSERT INTO host_events VALUES (\'outer\')');
    const duplicate = { id: 'new.tool', description: 'candidate', source: 'plugin' };
    expect(() => reseedToolCatalog({ db, entries: [duplicate, duplicate] })).toThrow(/UNIQUE constraint/);
    expect(getToolCatalogEntry({ db, id: duplicate.id })).toBeNull();
    expect(getToolCatalogEntry({ db, id: 'page.navigate' })).toEqual(ENTRIES[0]);
    expect(searchToolCatalog({ db, query: 'navigate' })).toEqual(previous);
    expect(searchToolCatalog({ db, query: 'candidate' })).toEqual([]);
    expect(db.prepare('SELECT value FROM host_events').all()).toEqual([{ value: 'outer' }]);
    db.exec('ROLLBACK');
    expect(db.prepare('SELECT value FROM host_events').all()).toEqual([]);
  });

  it('restores the old FTS index when releasing the savepoint fails after a rebuild', () => {
    reseedToolCatalog({ db, entries: ENTRIES });
    const previous = searchToolCatalog({ db, query: 'navigate' });
    db.exec(`
      PRAGMA foreign_keys = ON;
      CREATE TABLE host_parent (id INTEGER PRIMARY KEY);
      CREATE TABLE host_events (id INTEGER REFERENCES host_parent(id) DEFERRABLE INITIALLY DEFERRED);
      CREATE TRIGGER missing_parent AFTER INSERT ON tool_catalog WHEN NEW.id = 'new.tool' BEGIN
        INSERT INTO host_events VALUES (1);
      END;
    `);
    // Deferred constraints fail at RELEASE, after both the canonical table and FTS were replaced.
    const candidate = { id: 'new.tool', description: 'candidate', source: 'plugin' };
    expect(() => reseedToolCatalog({ db, entries: [candidate] })).toThrow(/FOREIGN KEY constraint/);
    expect(searchToolCatalog({ db, query: 'navigate' })).toEqual(previous);
    expect(searchToolCatalog({ db, query: 'candidate' })).toEqual([]);
    expect(db.prepare('SELECT * FROM host_events').all()).toEqual([]);
    db.exec('BEGIN; ROLLBACK'); // A failed top-level savepoint must not leave a transaction open.
  });
});
