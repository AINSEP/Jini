/** C2 factory validation accepts supported transports, and never opens/configures/closes a host kernel. */
import { expect, it, vi } from 'vitest';
import { createAgentSessionStoreForKernel } from '../sql/kernel.js';

// A package test supplies its own clock port; the system clock lives in the platform package.
const testClock = { nowMs: () => Date.now() };
it.each([
 [createAgentSessionStoreForKernel,'sqlite','better-sqlite3'],
 [createAgentSessionStoreForKernel,'postgres','pglite'],
 [createAgentSessionStoreForKernel,'postgres','pglite-socket'],
 [createAgentSessionStoreForKernel,'postgres','node-postgres'],
] as const)('accepts %s on %s/%s without I/O', (create,dialect,transport)=>{
 const run=vi.fn(),execute=vi.fn(),close=vi.fn();
 const store=create({kernel:{dialect,transport,run,execute,close} as any,clock:testClock});
 expect(Object.keys(store).sort()).toEqual(['clearSessionId','getSessionId','setSessionId']);
 expect(run).not.toHaveBeenCalled();expect(execute).not.toHaveBeenCalled();expect(close).not.toHaveBeenCalled();
});
it.each([
 ['wrong','wrong'], ['postgres','better-sqlite3'], ['sqlite','pglite'],
 ['sqlite','pglite-socket'], ['sqlite','node-postgres'], ['postgres','unknown'],
])('rejects mismatched %s/%s kernels before I/O',(dialect,transport)=>{
 const run=vi.fn(),close=vi.fn();
 expect(()=>createAgentSessionStoreForKernel({kernel:{dialect,transport,run,close} as any,clock:testClock})).toThrow('invalid agent session kernel');
 expect(run).not.toHaveBeenCalled();expect(close).not.toHaveBeenCalled();
});

it('query failures retain their cause under the public unavailable error',async()=>{
 const cause=new Error('driver query failed');const run=vi.fn(async()=>{throw cause;});
 const store=createAgentSessionStoreForKernel({kernel:{dialect:'sqlite',transport:'better-sqlite3',run} as any, clock: testClock });
 for(const action of [()=>store.getSessionId({ conversationId: 'c', agentId: 'a' }),()=>store.setSessionId({ conversationId: 'c', agentId: 'a', sessionId: 's' }),()=>store.clearSessionId({ conversationId: 'c', agentId: 'a' })]){
  await expect(action()).rejects.toMatchObject({name:'AgentSessionStoreError',code:'unavailable',message:'agent session store unavailable',cause});
 }
 expect(run).toHaveBeenCalledTimes(3);
});
