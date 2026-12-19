/** C2 neutral session-id import/declarations have no optional peers in an actual packed consumer. */
import { rmSync,writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { copyPackage, fixture, packages, run } from './packed-fixture.js';

let neutralDir: string;
let hostDir: string;

beforeAll(async () => {
  neutralDir = fixture({ prefix: 'c2-daemon-neutral-' });
  hostDir = fixture({ prefix: 'c2-session-host-types-' });
  // Load the workspace fixture by URL so the daemon build keeps its own TypeScript root.
  const fixtureUrl = new URL('../../../../../../scripts/testing/packed-fixture.js', import.meta.url);
  const { pack } = await import(fixtureUrl.href) as { pack(dir: string, name: string): Promise<void> };
  // Pack each real dependency once and leave the worker free to report progress during setup.
  const packed = await Promise.allSettled(['core', 'protocol', 'db', 'daemon'].map(name => pack(hostDir, name)));
  for (const result of packed) {
    if (result.status === 'rejected') throw result.reason;
  }
  // The neutral fixture gets only the daemon archive's files, without any host dependencies.
  copyPackage({ dir: neutralDir, name: '@jini-ai/daemon', source: join(hostDir, 'node_modules/@jini-ai/daemon') });
}, 240_000);

afterAll(() => {
  for (const dir of [neutralDir, hostDir].filter(Boolean)) rmSync(dir, { recursive: true, force: true });
});

it('neutral packed port works with no db/Kysely/drivers/React and keeps declaration imports usable',()=>{
 const dir = neutralDir;
  const result=run({dir,source:`const {createInMemoryAgentSessionStore}=await import('@jini-ai/daemon/store/agent-sessions');const s=createInMemoryAgentSessionStore({});await s.setSessionId({conversationId:'a:b',agentId:'c',sessionId:'one'});await s.setSessionId({conversationId:'a',agentId:'b:c',sessionId:'two'});console.log(JSON.stringify([await s.getSessionId({conversationId:'a:b',agentId:'c'}),await s.getSessionId({conversationId:'a',agentId:'b:c'})]));`});
  expect(result.status).toBe(0);expect(result.stderr).toBe('');expect(JSON.parse(result.stdout)).toEqual(['one','two']);
  for(const peer of ['@jini-ai/db','kysely','better-sqlite3','pg','@electric-sql/pglite','react'])expect(run({dir,source:`await import(${JSON.stringify(peer)})`}).status).not.toBe(0);
  writeFileSync(join(dir,'consumer.ts'),`import {createInMemoryAgentSessionStore,type AgentSessionStore} from '@jini-ai/daemon/store/agent-sessions'; const store:AgentSessionStore=createInMemoryAgentSessionStore({});void store;`);
  const req=createRequire(join(packages,'daemon/package.json'));const check=spawnSync(process.execPath,[req.resolve('typescript/bin/tsc'),'--noEmit','--strict','--module','NodeNext','--moduleResolution','NodeNext','--target','ES2022','consumer.ts'],{cwd:dir,encoding:'utf8'});
  expect(check.stdout+check.stderr).toBe('');expect(check.status).toBe(0);
},60_000);

it('SQL factory declarations accept the host numeric timestamp and extra tables without a cast',()=>{
 const dir = hostDir;
  copyPackage({dir,name:'kysely',source:join(packages,'db/node_modules/kysely')});
  writeFileSync(join(dir,'consumer.ts'),`import type {KyselyKernel} from '@jini-ai/db/kernel';
import {createAgentSessionStoreForKernel} from '@jini-ai/daemon/store/agent-sessions/kernel';
type HostDatabase={assistant_agent_sessions:{conversation_id:string;agent_id:string;session_id:string;updated_at:number};ai_chats:{id:string};assistant_conversation_tool_approvals:{conversation_id:string}};
declare const kernel:KyselyKernel<HostDatabase>;
void createAgentSessionStoreForKernel({clock:{nowMs:()=>0},kernel});`);
  const req=createRequire(join(packages,'daemon/package.json'));const check=spawnSync(process.execPath,[req.resolve('typescript/bin/tsc'),'--noEmit','--strict','--skipLibCheck','--module','NodeNext','--moduleResolution','NodeNext','--target','ES2022','consumer.ts'],{cwd:dir,encoding:'utf8'});
  expect(check.stdout+check.stderr).toBe('');expect(check.status).toBe(0);
},60_000);
