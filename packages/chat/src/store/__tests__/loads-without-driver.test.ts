/** C1 packed consumers: plain Node resolution in disposable isolated installs, never bundler erasure. */
import { parseNpmPackJson } from '../../../../../scripts/lib/npm-pack-json.js';
import { execFile, spawnSync } from 'node:child_process';
import { rm } from 'node:fs/promises';
import { setImmediate } from 'node:timers/promises';
import { promisify } from 'node:util';
import { constants, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, sep } from 'node:path';
import { createRequire, isBuiltin } from 'node:module';
import { fileURLToPath } from 'node:url';
import { beforeAll, afterAll, expect, it } from 'vitest';
const packageRoot=fileURLToPath(new URL('../../../',import.meta.url));
const dbRoot=join(packageRoot,'../db');
function copyPackage(name:string,source:string,dir:string){
 const dest=join(dir,'node_modules',name);mkdirSync(dirname(dest),{recursive:true});const root=realpathSync(source);cpSync(root,dest,{recursive:true,filter:path=>!relative(root,path).split(sep).includes('node_modules')});
}
function copyRuntimeTree(name:string,source:string,dir:string,seen=new Set<string>()){
 if(seen.has(name))return;seen.add(name);copyPackage(name,source,dir);
 const root=realpathSync(source),manifest=JSON.parse(readFileSync(join(root,'package.json'),'utf8'));
 const req=createRequire(join(root,'package.json'));
 for(const dependency of Object.keys(manifest.dependencies??{})){
  // Node resolves builtins to their specifiers, not files that can be copied.
  if(isBuiltin(dependency))continue;
  let entry=req.resolve(dependency),parent=dirname(realpathSync(entry));
  while(!existsSync(join(parent,'package.json')) || JSON.parse(readFileSync(join(parent,'package.json'),'utf8')).name!==dependency){
   const next=dirname(parent);if(next===parent)throw new Error(`Cannot locate installed package ${dependency}`);parent=next;
  }
  copyRuntimeTree(dependency,parent,dir,seen);
 }
}
function run(dir:string,source:string){return spawnSync(process.execPath,['--input-type=module','-e',source],{cwd:dir,encoding:'utf8'});}
// Copy complete trees without filtering or resolving dependencies again. A filesystem
// clone can share storage, but installing a driver must affect only its own consumer.
function cloneInstall(source: string, destination: string) {
 cpSync(source, destination, { recursive: true, mode: constants.COPYFILE_FICLONE });
 // Yield once per install so the worker can report progress without an async hop per file.
 return setImmediate();
}

function registerPackedConsumers() {
let root:string;
let dirs:Record<string,string>;
beforeAll(async () => {
 root=mkdtempSync(join(tmpdir(),'chat-packed-'));
 // Allow the test worker to deliver progress updates while the package and trees are copied.
 const execute = promisify(execFile);
 const { stdout } = await execute('npm',['pack','--offline','--ignore-scripts','--json','--cache',join(root,'npm-cache'),'--pack-destination',root],{cwd:packageRoot,encoding:'utf8'});
 const pack = parseNpmPackJson({ stdout }).filename;
 const store = join(root, 'store');
 const neutral = join(root, 'neutral');
 const sqlite = join(root, 'sqlite');
 dirs = { store, neutral, sqlite, pglite: join(root, 'pglite'), postgres: join(root, 'postgres') };
 const dest = join(store, 'node_modules/@jini-ai/chat');
 mkdirSync(dest, { recursive: true });
 writeFileSync(join(store, 'package.json'), JSON.stringify({ type: 'module' }));
 await execute('tar', ['-xzf', join(root, pack), '-C', dest, '--strip-components', '1']);
 // Optional peers are installed per entry: store is peer-free, while core and SQL redact via observability.
 // The neutral store's declarations import core's `list-page` types, so core is installed for every entry.
 copyPackage('@jini-ai/core', join(packageRoot, '../core'), store);

 // 24d45ab9 added a declared tokenizer dependency; isolated installs need its runtime closure.
 await cloneInstall(store, neutral);
 copyRuntimeTree('@jini-ai/observability', join(packageRoot, '../observability'), neutral);
 // Core's A2UI activity projection owns this closure; SQL stores must not need it, so fork SQL first.
 // Wave B moved the A2UI surface readers from @jini-ai/agentic/a2ui to @jini-ai/protocol/a2ui (now a
 // required chat dependency), so core needs protocol and its zod, not agentic.
 await cloneInstall(neutral, sqlite);
 copyRuntimeTree('@jini-ai/protocol', join(packageRoot, '../protocol'), neutral);
 dirs.borrowed = join(root, 'borrowed');
 await cloneInstall(sqlite, dirs.borrowed);
 copyPackage('kysely', join(dbRoot, 'node_modules/kysely'), dirs.borrowed);
 copyPackage('@jini-ai/db', dbRoot, sqlite);
 copyPackage('kysely', join(dbRoot, 'node_modules/kysely'), sqlite);
 await cloneInstall(sqlite, dirs.pglite!);
 await cloneInstall(sqlite, dirs.postgres!);
}, 120_000);
afterAll(async () => { if (root) await rm(root, { recursive: true, force: true }); });
it('neutral store loads without any optional peer installed',()=>{
 const result=run(dirs.store!,`const {ChatStoreError}=await import('@jini-ai/chat/store');const error=new ChatStoreError({code:'conflict'});console.log(JSON.stringify([error.name,error.code]));`);
 expect(result.stderr).toBe('');expect(result.status).toBe(0);expect(JSON.parse(result.stdout)).toEqual(['ChatStoreError','conflict']);
 const manifest=JSON.parse(readFileSync(join(packageRoot,'package.json'),'utf8'));
 for(const name of Object.keys(manifest.peerDependencies)){
  const missing=run(dirs.store!,`await import(${JSON.stringify(name)})`);expect(missing.status).not.toBe(0);expect(missing.stderr).toContain('ERR_MODULE_NOT_FOUND');
 }
});
it('neutral store and core work with no database, SQL or React packages installed',()=>{
 const result=run(dirs.neutral!,`const s=await import('@jini-ai/chat/store'); const c=await import('@jini-ai/chat/core'); const e=new s.ChatStoreError({ code: 'conflict' }); console.log(JSON.stringify([e.name,e.code,c.isTerminalRunStatus({ status: 'succeeded' })]));`);
 expect(result.stderr).toBe('');expect(result.status).toBe(0);expect(JSON.parse(result.stdout)).toEqual(['ChatStoreError','conflict',true]);
 for(const name of ['@jini-ai/db','kysely','better-sqlite3','pg','@electric-sql/pglite','react','react-dom']){
  const missing=run(dirs.neutral!,`await import(${JSON.stringify(name)})`);expect(missing.status).not.toBe(0);expect(missing.stderr).toContain('ERR_MODULE_NOT_FOUND');
 }
});
it('neutral declarations typecheck without installing any optional peer',()=>{
 const dir=dirs.store!;writeFileSync(join(dir,'consumer.ts'),`import { ChatStoreError, type ChatHistoryStore, type ChatStore } from '@jini-ai/chat/store'; const error: Error = new ChatStoreError({ code: 'invalid-input' }); declare const s: ChatStore; const old: ChatHistoryStore=s; void [error,old];`);
 const compiler=join(packageRoot,'../../node_modules/tsrs/bin/tsrs');
 const result=spawnSync(process.execPath,[compiler,'--noEmit','--strict','--module','NodeNext','--moduleResolution','NodeNext','--target','ES2022','consumer.ts'],{cwd:dir,encoding:'utf8'});
 expect(result.stdout+result.stderr).toBe('');expect(result.status).toBe(0);
});
it.each(['sqlite','pglite','postgres'])('%s entry loads with core, observability, db and Kysely, validates invocation, and leaves neutral store usable',name=>{
 const factory=`create${name==='sqlite'?'Sqlite':name==='pglite'?'Pglite':'Postgres'}ChatStore`;
 // Core usability is checked in its own fixture; importing it here would conceal SQL-to-A2UI coupling.
 const result=run(dirs[name]!,`const a=await import('@jini-ai/chat/store/${name}'); let code;try{a.${factory}({kernel:{dialect:'wrong',transport:'wrong'},scope:{scopeId:'s',ownerKind:'user',ownerId:'u'}});}catch(e){code=e.code;}const s=await import('@jini-ai/chat/store');console.log(JSON.stringify([code,new s.ChatStoreError({ code: 'unavailable' }).code]));`);
 expect(result.stderr).toBe('');expect(result.status).toBe(0);expect(JSON.parse(result.stdout)).toEqual(['invalid-input','unavailable']);
 for(const peer of ['@jini-ai/agentic','zod','@jini-ai/ui','react','react-dom']){
  const missing=run(dirs[name]!,`await import(${JSON.stringify(peer)})`);expect(missing.status).not.toBe(0);expect(missing.stderr).toContain('ERR_MODULE_NOT_FOUND');
 }
 const missing=run(dirs[name]!,`await import(${JSON.stringify(name==='sqlite'?'better-sqlite3':name==='pglite'?'@electric-sql/pglite':'pg')})`);
 expect(missing.status).not.toBe(0);expect(missing.stderr).toContain('ERR_MODULE_NOT_FOUND');
});
it('borrows an existing SQLite kernel without the database package', () => {
 const result = run(dirs.borrowed!, `
   import { createSqliteChatStore } from '@jini-ai/chat/store/sqlite';
   const store = createSqliteChatStore({
     clock: { nowMs: () => 0 }, kernel: { dialect: 'sqlite', transport: 'better-sqlite3' },
     scope: { scopeId: 's', ownerKind: 'user', ownerId: 'u' },
   });
   console.log(typeof store.pageMessages);
 `);
 expect(result.stderr).toBe('');
 expect(result.status).toBe(0);
 expect(result.stdout.trim()).toBe('function');
});
it('SQLite packed consumer needs only the injected SQLite driver, core, observability, db and Kysely',()=>{
 // Copy the installed driver's declared dependency tree, not an older version's dependency list.
 const dir=dirs.sqlite!;const sqliteRoot=realpathSync(join(dbRoot,'node_modules/better-sqlite3'));
 copyRuntimeTree('better-sqlite3',sqliteRoot,dir);
 const result=run(dir,`import Database from 'better-sqlite3';import {sqliteKernel} from '@jini-ai/db/kernel/sqlite';import {ensureChatHistoryTables,createSqliteChatStore} from '@jini-ai/chat/store/sqlite';const db=new Database(':memory:');db.pragma('foreign_keys=ON');ensureChatHistoryTables({db});const s=createSqliteChatStore({clock:{nowMs:()=>Date.now()},kernel:sqliteKernel({ source: db }),scope:{scopeId:'s',ownerKind:'user',ownerId:'u'}});await s.create({id:'c'});await s.appendMessage({ conversationId: 'c', message: {id:'m',role:'user',content:'hello'} });console.log(JSON.stringify((await s.pageMessages({conversationId:'c'})).items.map(m=>m.content)));db.close();`);
 expect(result.stderr).toBe('');expect(result.status).toBe(0);expect(JSON.parse(result.stdout)).toEqual(['hello']);
});
it('PGlite packed consumer runs without SQLite, pg or React',()=>{
 const dir=dirs.pglite!;copyPackage('@electric-sql/pglite',join(dbRoot,'node_modules/@electric-sql/pglite'),dir);
 const result=run(dir,`import {PGlite} from '@electric-sql/pglite';import {openPgliteKernel} from '@jini-ai/db/kernel/pglite';import {createPgliteChatStore} from '@jini-ai/chat/store/pglite';import {sql} from 'kysely';const k=openPgliteKernel({PGlite});for(const stmt of ${JSON.stringify(readFileSync(join(packageRoot,'src/store/__tests__/pg-schema.sql'),'utf8'))}.split(';').map(s=>s.trim()).filter(Boolean))await k.execute(sql.raw(stmt));const s=createPgliteChatStore({clock:{nowMs:()=>Date.now()},kernel:k,scope:{scopeId:'s',ownerKind:'user',ownerId:'u'}});await s.create({id:'c'});console.log(JSON.stringify((await s.pageConversations({})).items.map(c=>c.id)));await k.close();`);
 expect(result.stderr).toBe('');expect(result.status).toBe(0);expect(JSON.parse(result.stdout)).toEqual(['c']);
 for(const name of ['better-sqlite3','pg','react'])expect(run(dir,`await import(${JSON.stringify(name)})`).status).not.toBe(0);
});

it('unavailable SQL adapters fail clearly while neutral and core remain usable',()=>{
 const result=run(dirs.neutral!,`const codes=[];for(const name of ['sqlite','pglite','postgres']){try{await import('@jini-ai/chat/store/'+name);}catch(error){codes.push(error.code);}}const {ChatStoreError}=await import('@jini-ai/chat/store');const {isTerminalRunStatus}=await import('@jini-ai/chat/core');console.log(JSON.stringify([codes,new ChatStoreError({ code: 'unavailable' }).code,isTerminalRunStatus({ status: 'succeeded' })]));`);
 expect(result.stderr).toBe('');expect(result.status).toBe(0);expect(JSON.parse(result.stdout)).toEqual([['ERR_MODULE_NOT_FOUND','ERR_MODULE_NOT_FOUND','ERR_MODULE_NOT_FOUND'],'unavailable',true]);
});
it('Postgres packed consumer constructs with injected pg, without SQLite, PGlite or React',()=>{
 const dir=dirs.postgres!;copyRuntimeTree('pg',join(dbRoot,'node_modules/pg'),dir);
 const result=run(dir,`import pg from 'pg';import {openPostgresKernel} from '@jini-ai/db/kernel/postgres';import {createPostgresChatStore} from '@jini-ai/chat/store/postgres';const k=openPostgresKernel({pg});const s=createPostgresChatStore({clock:{nowMs:()=>Date.now()},kernel:k,scope:{scopeId:'s',ownerKind:'user',ownerId:'u'}});console.log(JSON.stringify([k.transport,typeof s.pageConversations]));await k.close();`);
 expect(result.stderr).toBe('');expect(result.status).toBe(0);expect(JSON.parse(result.stdout)).toEqual(['node-postgres','function']);
 for(const name of ['better-sqlite3','@electric-sql/pglite','react'])expect(run(dir,`await import(${JSON.stringify(name)})`).status).not.toBe(0);
});

// Builtins are runtime capabilities, not package directories to copy into an isolated install.
it.each(['node:fs', 'string_decoder'])('isolated runtime fixtures preserve builtin dependency %s', dependency => {
 const name = dependency === 'node:fs' ? 'prefixed-builtin-fixture' : 'bare-builtin-fixture';
 const source = join(root, name);mkdirSync(source);
 writeFileSync(join(source, 'package.json'), JSON.stringify({name, main: 'index.cjs', dependencies: {[dependency]: '*'}}));
 writeFileSync(join(source, 'index.cjs'), `module.exports = typeof require(${JSON.stringify(dependency)}).${dependency === 'node:fs' ? 'readFile' : 'StringDecoder'};`);
 copyRuntimeTree(name, source, dirs.store!);
 const result = run(dirs.store!, `console.log((await import(${JSON.stringify(name)})).default)`);
 expect(result.stderr).toBe('');expect(result.status).toBe(0);expect(result.stdout.trim()).toBe('function');
 expect(existsSync(join(dirs.store!, 'node_modules', dependency))).toBe(false);
});

it('names the missing SQL peer and how to install it', () => {
 const result = run(dirs.neutral!, "await import('@jini-ai/chat/store/postgres')");
 expect(result.status).not.toBe(0);
 expect(result.stderr).toContain('Install kysely');
});
}

registerPackedConsumers();
