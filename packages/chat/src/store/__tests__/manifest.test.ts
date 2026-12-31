/** C1 manifest contracts: explicit entry runtimes and optional, injected SQL peers. */
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
const manifest=JSON.parse(readFileSync(new URL('../../../package.json',import.meta.url),'utf8'));
it('keeps neutral and browser entries unchanged while SQL entries are explicit Node subpaths',()=>{
 for(const entry of ['.','./core'])expect(manifest.jini.entries[entry]).toBe('universal');
 for(const entry of ['./react','./react/chat-pane','./react/styles/reference.css'])expect(manifest.jini.entries[entry]).toBe('browser');
 for(const path of ['store','store/sqlite','store/pglite','store/postgres']){
  expect(manifest.exports[`./${path}`]).toEqual({types:`./dist/${path}/index.d.ts`,import:`./dist/${path}/index.js`});
  expect(manifest.typesVersions['*'][path]).toEqual([`./dist/${path}/index.d.ts`]);
  expect(manifest.jini.entries[`./${path}`]).toBe(path==='store'?'universal':'node');
 }
 expect(Object.keys(manifest.exports).some(key=>key.includes('*'))).toBe(false);
 expect(manifest.jini.neutralEntries).toEqual(['src/store/contracts']);
});
it('makes every SQL, React and surface-card UI peer optional, with one pinned dev Kysely and PGlite',()=>{
 // The surface-card peers became optional in d5abdfbc; Recharts is now artifact-owned.
 const peers={kysely:'^0.29.6','better-sqlite3':'^13.0.0','@electric-sql/pglite':'0.5.8',pg:'^8.23.0',react:'^18.3.0 || ^19.0.0','react-dom':'^18.3.0 || ^19.0.0',
  '@mcp-ui/client':'7.1.1','@radix-ui/react-checkbox':'^1.3.11','@radix-ui/react-label':'^2.1.15','@radix-ui/react-radio-group':'^1.4.7','@radix-ui/react-select':'^2.3.7','@radix-ui/react-slot':'^1.3.3',
  // Drawn screens load Open UI only from their own opt-in entry.
  '@openuidev/react-ui':'0.20.6','@openuidev/react-lang':'1.3.1','@openuidev/react-components':'0.0.8'};
 const jiniPeers={'@jini-ai/ui':'^0.7.12'};
 expect(manifest.peerDependencies).toEqual({...peers,...jiniPeers});
 // SQL stores and surface cards use core's default clock at runtime, so core is required.
 // Default widget/bridge/SQL entries load db, diagnostics and Kysely, so they became regular
 // dependencies (deaf9cc, squashed; pinned alike by dbpkg-chat-manifest.test.ts).
 // Kysely is an optional peer again, for the opt-in SQL adapters. The database package is a regular dependency because
 // only core and protocol may be host-supplied without an approved layer exception.
 // Wave B made protocol required: core's run-activity reads A2UI surface ids from it (7b601411).
 // packages/README.md's optional-peer contract requires default runtime libraries as dependencies:
 // runtime/durable-run-store -> core/index -> run-activity -> protocol/a2ui loads zod/v3 schemas.
 // Zod is required; every SQL, React and surface-card UI peer above remains optional.
 expect(manifest.dependencies).toEqual({'@ag-ui/core':'1.0.4','@jini-ai/core':'workspace:^','@jini-ai/db':'workspace:^',
  '@jini-ai/observability':'workspace:^','@jini-ai/protocol':'workspace:^','@jini-ai/agent-runtime':'workspace:^',
  papaparse:'5.7.1',zod:'^4.6.6'});
 expect(manifest.peerDependenciesMeta).not.toHaveProperty('@jini-ai/agent-runtime');
 // @jini-ai/agentic is imported only by chat tests (G-STALE-DEPS row 14), so it is a devDependency, never a dependency.
 expect(manifest.devDependencies['@jini-ai/agentic']).toBe('workspace:^');
 for(const name of Object.keys({...peers,...jiniPeers})){
  expect(manifest.peerDependenciesMeta[name]).toEqual({optional:true});
  expect(manifest.dependencies??{}).not.toHaveProperty(name);
 }
 expect(manifest.jini.optionalPeerEntries.kysely).toEqual([
  './store/sqlite','./store/pglite','./store/postgres','./store/runtime','./store/attempt-base-retention',
 ]);
 expect(manifest.devDependencies.kysely).toBe('0.29.6');expect(manifest.devDependencies['@electric-sql/pglite']).toBe('0.5.8');
});
