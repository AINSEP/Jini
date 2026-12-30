/** C2 plain Node packed server memory boot proves it cannot autoload a SQLite driver. */
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { expect,it } from 'vitest';
import { fixture,pack,copyRuntimeTree,packages,run } from '../fixtures/packed-fixture.js';
it('memory composition runs from the packed server with no SQLite, pg, PGlite or React installed',async()=>{
 const dir=fixture('c2-server-memory-');try {
  // Copy installed hard dependencies recursively, then replace server with its actual offline pack.
  // Optional peers overlap heavily with the server's dependencies. Copy each package once.
  const copied = new Set<string>();
  copyRuntimeTree(dir,'@jini-ai/server',join(packages,'server'),copied);
  // The host chooses these optional engine peers; memory boot still installs no DB driver or React.
  for (const name of ['daemon', 'agent-runtime', 'http-kit', 'sidecar', 'db', 'chat', 'registry', 'oauth', 'platform', 'node-adapters', 'observability', 'integrations']) {
   copyRuntimeTree(dir, `@jini-ai/${name}`, join(packages, name), copied);
  }
  copyRuntimeTree(dir, 'express', join(packages, 'server/node_modules/express'), copied);
  await pack(dir,'server');
  const result=run(dir,`const {composeJiniKernel}=await import('@jini-ai/server');const {installRouteRegistrationGuard}=await import('@jini-ai/http-kit');const {default:express}=await import('express');const pf=await import('@jini-ai/platform/fs');const pp=await import('@jini-ai/platform/process');const af=await import('@jini-ai/node-adapters/fs');const ap=await import('@jini-ai/node-adapters/process');const ps=await import('@jini-ai/platform/system');const osPorts={spawn:ap.nodeSpawnPort,processes:ap.createProcessControlPort({functions:pp}),fileLock:af.createFileLockPort(pf),writer:af.createAtomicWriterPort(pf),commandShell:ap.nodeCommandShell,clock:ps.createSystemClock()};const app=express();installRouteRegistrationGuard({app});const k=await composeJiniKernel({app,security:{mode:'host'},adapter:{originPolicy:{isSameOrigin:()=>true}},resolvedPortRef:{current:0},storage:{kind:'memory'},osPorts,profile:'agent-core-v1',features:{delegatedToolCalls:false}});const entry=await k.base.eventLog.append({runId:'r',event:'probe',data:1});const replay=await k.base.eventLog.replay({runId:'r',afterCursor:null});console.log(JSON.stringify([k.base.sqlite,entry.data,replay.kind]));await k.close();await k.close();`);
  expect(result.status, result.stderr).toBe(0);expect(result.stderr).toBe('');expect(JSON.parse(result.stdout)).toEqual([null,1,'ok']);
  for(const peer of ['better-sqlite3','pg','@electric-sql/pglite','react']) {
   const missing=run(dir,`await import(${JSON.stringify(peer)})`);expect(missing.status).not.toBe(0);expect(missing.stderr).toContain('ERR_MODULE_NOT_FOUND');
  }
 }finally{rmSync(dir,{recursive:true,force:true});}
},60_000);
