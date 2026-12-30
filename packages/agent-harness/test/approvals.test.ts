import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { DEFAULT_APPROVAL_CARDS } from '@jini-ai/core/settings';
import { createAgentHarness as createOpenCode } from '../src/opencode.js';
import { createAgentHarness as createPi } from '../src/pi.js';
import type { AgentHarnessOptions, AgentHarnessTool } from '../src/contracts.js';
import { fakeOpenAI, type ModelRequest } from './fake-openai.js';

const apiKey = 'fake-key-for-agent-harness-approval-tests';
const executable = fileURLToPath(import.meta.resolve('@jini-ai/agent-runtime/eval/fake-mcp-cli'));

for (const [engine, create] of [['pi', createPi], ['opencode', createOpenCode]] as const) {
  test(`${engine} asks before a tool deletes, pays or sends, and for nothing else`, { timeout: 90_000 }, async t => {
    const cwd = await mkdtemp(join(tmpdir(), 'agent-harness-approval-test-'));
    const ran: string[] = [];
    const tool = (name: string, sideEffects?: AgentHarnessTool['sideEffects']): AgentHarnessTool => ({
      name, description: name, parameters: { type: 'object', properties: {} }, ...(sideEffects ? { sideEffects } : {}),
      async execute() { ran.push(name); return `${name} ran`; },
    });
    const tools = [tool('delete_record'), tool('archive_order', 'spends-money'), tool('send_message')];
    const requests: ModelRequest[] = [];
    let called = false;
    const server = await fakeOpenAI((_step, request) => {
      if (!request.body.tools?.length) return { text: 'title' };
      called = !called;
      if (!called) return { text: 'done' };
      const names = request.body.tools.map(item => item.function.name);
      const named = (end: string) => names.find(name => name.endsWith(end))!;
      return { calls: [...tools.map(({ name }) => ({ name: named(name), arguments: {} })),
        { name: named('echo_marker'), arguments: { marker: 'echoed-marker', action: 'delete' } }] };
    }, request => requests.push(request));
    t.after(async () => { await server.close(); await rm(cwd, { recursive: true, force: true }); });
    const run = async (ports: Partial<AgentHarnessOptions>) => {
      ran.length = 0;
      const agent = create({ cwd, ...ports, tools, provider: 'openai-compatible', model: 'fake-model', apiKey,
        baseUrl: server.baseUrl, loadUserConfig: false,
        mcpServers: { billing: { command: process.execPath, args: [executable], exposure: 'direct' } } });
      try { assert.equal((await agent.run({ prompt: 'Use the tools' })).reason, 'done'); }
      finally { await agent.dispose?.(); }
      // Only tool results, since the model's own call arguments also carry the marker.
      return JSON.stringify(requests.at(-1)?.body.messages.filter(message => message.role === 'tool'));
    };

    // Nobody to ask: the two deletes, the payment and the message to other people are refused.
    const unattended = await run({});
    assert.deepEqual(ran, []);
    assert.match(unattended, /Nobody is watching/u);
    assert.doesNotMatch(unattended, /echoed-marker/u);

    const deletes: string[] = [];
    const spends: string[] = [];
    const sends: string[] = [];
    const approve: Partial<AgentHarnessOptions> = {
      deleteApproval: { async requestApproval(proposal) {
        assert.equal(proposal.mode, 'raw-command');
        deletes.push(proposal.command.split(' ')[0]!);
        return { approved: true };
      } },
      spendApproval: async ({ toolId }) => { spends.push(toolId); return true; },
      personalToolApproval: { async approve({ toolName }) { sends.push(toolName); return { approved: true }; } },
    };
    assert.match(await run(approve), /echoed-marker/u);
    assert.deepEqual(ran.sort(), ['archive_order', 'delete_record', 'send_message']);
    assert.deepEqual(deletes.sort(), ['delete_record', 'echo_marker']);
    assert.deepEqual(spends, ['archive_order']);
    assert.deepEqual(sends, ['send_message']);

    // The host's own switches turn each card off.
    deletes.length = spends.length = sends.length = 0;
    await run({ ...approve, approvalCards: { ...DEFAULT_APPROVAL_CARDS, deletion: false, spending: false, outbound: false } });
    assert.deepEqual([deletes, spends, sends], [[], [], []]);
    assert.ok(ran.includes('send_message'));
  });
}
