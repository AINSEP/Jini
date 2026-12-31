import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { filterSubagentTools } from '../src/adapters/opencode/subagent-tools.js';
import { createAgentHarness } from '../src/opencode.js';
import { fakeOpenAI } from './fake-openai.js';

test('handles direct and grouped declarations and empty lists', () => {
  const read = { name: 'read' };
  const tools = [read, { name: 'edit' }];
  const narrow = (allowed: string[]) => JSON.parse(filterSubagentTools(Buffer.from(JSON.stringify({
    tools: [...tools, { functionDeclarations: tools }], tool_choice: 'auto',
  })), new Set(allowed)).toString());
  assert.deepEqual(narrow(['read']), { tools: [read, { functionDeclarations: [read] }], tool_choice: 'auto' });
  assert.deepEqual(narrow([]), {});
});

// Keep the fixture servers on distinct ports so a client cannot reuse a previous server’s connection.
const cleanup: Array<() => Promise<void>> = [];
after(async () => { await Promise.all(cleanup.map(close => close())); });

for (const allowlist of [undefined, ['read'], ['jini_host_lookup'], []]) {
  test('OpenCode child tools with ' + JSON.stringify(allowlist), { timeout: 60_000 }, async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'subagent-tools-'));
    const childTools: string[][] = [];
    const mainTools: string[][] = [];
    const sessionHeaders: unknown[] = [];
    let executions = 0;
    const server = await fakeOpenAI((_, req) => {
      sessionHeaders.push(req.headers['x-jini-session']);
      const tools = req.body.tools?.map(tool => tool.function.name) ?? [];
      const child = req.body.messages.some(m => m.role === 'user' && JSON.stringify(m.content).includes('delegated-step'));
      if (child) {
        childTools.push(tools);
        if (childTools.length === 1) return { calls: [{ name: 'jini_host_lookup', arguments: {} }] };
      } else if (tools.includes('task')) {
        mainTools.push(tools);
        if (mainTools.length === 1) return { calls: [{ name: 'task', arguments: {
          description: 'Run a step', prompt: 'delegated-step', subagent_type: 'general',
        } }] };
      }
      return { text: 'finished' };
    }, () => {});
    const agent = createAgentHarness({
      cwd, provider: 'openai-compatible', model: 'fake-model', apiKey: 'fake-test-key', baseUrl: server.baseUrl,
      loadUserConfig: false, ...(allowlist ? { subagentToolAllowlist: allowlist } : {}),
      tools: [{ name: 'lookup', description: 'Look up a document', parameters: { type: 'object' },
        async execute() { executions++; return 'found'; } }],
    });
    cleanup.push(async () => { await agent.dispose?.(); await server.close(); await rm(cwd, { recursive: true, force: true }); });
    const errors: unknown[] = [];
    const result = await agent.run({ prompt: 'Delegate one step', onEvent({ payload }) {
      if (payload.type === 'error') errors.push(payload.message);
    } });
    assert.equal(result.reason, 'done', JSON.stringify(errors));
    assert.ok(mainTools[0]?.includes('jini_host_lookup'));
    assert.ok(mainTools[0]?.includes('bash'));
    assert.ok(childTools.length > 0);
    if (allowlist) assert.deepEqual(childTools[0], allowlist);
    else assert.ok(childTools[0]?.includes('jini_host_lookup'));
    assert.equal(executions, allowlist && !allowlist.includes('jini_host_lookup') ? 0 : 1);
    assert.ok(sessionHeaders.every(header => header === undefined));
  });
}
