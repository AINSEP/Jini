/** C2 requires real Postgres; an unavailable disposable database is a failure, never a skip. */
import pg from 'pg';
import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { expect,it } from 'vitest';
import { openPostgresKernel } from '@jini-ai/db/kernel/postgres';
import { scopeToSchema } from '@jini-ai/db/kernel';
import { createAgentSessionStoreForKernel } from '../sql/kernel.js';
import type { AgentSessionDatabase } from '../sql/repo.js';
import { schema } from './fixtures.js';
import { sqlSessionContract } from './sql-contract.js';

// A package test supplies its own clock port; the system clock lives in the platform package.
const testClock = { nowMs: () => Date.now() };
function url():string {
 const value=process.env.JINI_DAEMON_TEST_POSTGRES_URL;
 if(!value || !/^jini_daemon_test_/.test(new URL(value).pathname.slice(1)))throw new Error('Set JINI_DAEMON_TEST_POSTGRES_URL to a disposable jini_daemon_test_* database.');
 return value;
}
async function pair(){
 const name='session_test_'+randomUUID().replaceAll('-','');
 // Raw fixture DDL and contract queries bypass scopeToSchema; pin every dedicated pool connection too.
 const connection=new URL(url());connection.searchParams.set('options',`-c search_path=${name}`);
 const a=openPostgresKernel<AgentSessionDatabase>({pg,connectionString:connection.href}),b=openPostgresKernel<AgentSessionDatabase>({pg,connectionString:connection.href});
 try {
  await a.execute(sql`CREATE SCHEMA ${sql.id(name)}`);
  const ka=scopeToSchema({ kernel: a, schema: name }),kb=scopeToSchema({ kernel: b, schema: name });await schema(ka);
  return {a:ka,b:kb,close:async()=>{try{await a.execute(sql`DROP SCHEMA ${sql.id(name)} CASCADE`);}finally{await Promise.all([a.close(),b.close()]);}}};
 }catch(error){await Promise.all([a.close(),b.close()]);throw error;}
}
sqlSessionContract(async()=>{const f=await pair();return {kernel:f.a,store:createAgentSessionStoreForKernel({kernel:f.a, clock: testClock }),close:f.close};},(input)=>createAgentSessionStoreForKernel(input));
it('two independent connections concurrently set the same pair without duplicate rows',async()=>{
 const f=await pair();try {
  const a=createAgentSessionStoreForKernel({kernel:f.a, clock: testClock }),b=createAgentSessionStoreForKernel({kernel:f.b, clock: testClock });
  await Promise.all([a.setSessionId({ conversationId: 'a:b', agentId: 'c', sessionId: 'one' }),b.setSessionId({ conversationId: 'a:b', agentId: 'c', sessionId: 'two' })]);
  expect(['one','two']).toContain(await a.getSessionId({ conversationId: 'a:b', agentId: 'c' }));
  const rows=await f.a.query<{n:string}>(sql`SELECT COUNT(*) AS n FROM assistant_agent_sessions`);expect(Number(rows[0]?.n)).toBe(1);
 }finally{await f.close();}
});
