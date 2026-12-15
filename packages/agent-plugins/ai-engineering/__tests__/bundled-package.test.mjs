import assert from 'node:assert/strict';
import test from 'node:test';
import { testBundledPackage } from '../../__tests__/test-bundled-skill-plugin.mjs';

const bundle = testBundledPackage({ url: import.meta.url, name: 'ai-engineering', version: '0.1.0' });

test('AI engineering ships app workflows, not toolkit dispatch instructions', async () => {
  const { names, read } = await bundle();
  for (const name of ['rag-ai-integration', 'llm-operations', 'agent-evaluation', 'context-engineering', 'tool-design']) assert.ok(names.includes(name), name);
  const llm = await read('skills/llm-operations/SKILL.md');
  assert.doesNotMatch(llm, /peer-llm-dispatch|codex-dispatch/);
  assert.doesNotMatch(await read('skills/agent-evaluation/SKILL.md'), /Post-Programmer|Coordinator/);
  await assert.rejects(read('skills/llm-operations/references/peer-llm-dispatch.md'), { code: 'ENOENT' });
});
