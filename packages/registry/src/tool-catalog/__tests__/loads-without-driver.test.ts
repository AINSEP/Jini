/** C2 registry neutral catalog and borrowed adapter work as actual packed entries. */
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { fixture, pack, packages, copyRuntimeTree, run } from '../../../../../scripts/testing/packed-fixture.js';

let dir: string;

beforeAll(async () => {
  dir = fixture('c2-registry-packed-');
  // Use real tarballs. Packing core's full export tree is fixture setup and can dominate wall time on CI.
  const packed = await Promise.allSettled([pack(dir, 'core'), pack(dir, 'registry')]);
  for (const result of packed) {
    if (result.status === 'rejected') throw result.reason;
  }
  copyRuntimeTree(dir, 'stemmer', join(packages, 'core/node_modules/stemmer'));
}, 180_000);

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

it('neutral/adapter imports need no driver/db/Kysely/React and FTS runs with the injected host driver', () => {
  let result = run(dir, `const a=await import('@jini-ai/registry/tool-catalog/sqlite');console.log(typeof a.searchToolCatalog);`);
  expect(result.status, result.stderr).toBe(0);
  expect(result.stderr).toBe('');
  expect(result.stdout.trim()).toBe('function');

  for (const peer of ['better-sqlite3', '@jini-ai/db', 'kysely', 'react']) {
    const missing = run(dir, `await import(${JSON.stringify(peer)})`);
    expect(missing.status).not.toBe(0);
    expect(missing.stderr).toContain('ERR_MODULE_NOT_FOUND');
  }

  copyRuntimeTree(dir, 'better-sqlite3', join(packages, 'db/node_modules/better-sqlite3'));
  result = run(dir, `import Database from 'better-sqlite3';import {ensureToolCatalogTables,reseedToolCatalog,searchToolCatalog,getToolCatalogEntry} from '@jini-ai/registry/tool-catalog/sqlite';const db=new Database(':memory:');ensureToolCatalogTables({ db });reseedToolCatalog({ db, entries: [{id:'page.edit',description:'Edit pages',source:'plugin',inputSchema:{type:'object'}}] });console.log(JSON.stringify([searchToolCatalog({ db, query: 'edit' }).map(x=>x.id),getToolCatalogEntry({ db, id: 'page.edit' })]));db.close();`);
  expect(result.status, result.stderr).toBe(0);
  expect(result.stderr).toBe('');
  expect(JSON.parse(result.stdout)).toEqual([
    ['page.edit'],
    { id: 'page.edit', description: 'Edit pages', source: 'plugin', inputSchema: { type: 'object' } },
  ]);
}, 30_000);
