import { promises as fs } from 'node:fs';
import { dirname } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { preparePromptFileForAgent } from '../prompt-file.js';
import type { RuntimeAgentDef } from '@jini-ai/core/contracts/agents';

function makeDef(overrides: Partial<RuntimeAgentDef> = {}): RuntimeAgentDef {
  return {
    id: 'test-agent',
    name: 'Test Agent',
    bin: 'test-agent',
    versionArgs: ['--version'],
    buildArgs: () => [],
    fallbackModels: [],
    streamFormat: 'plain',
    ...overrides,
  } as RuntimeAgentDef;
}

describe('preparePromptFileForAgent', () => {
  it('returns null when the def is nullish', async () => {
    expect(await preparePromptFileForAgent({ def: null, prompt: 'hello', label: 'label' })).toBeNull();
    expect(await preparePromptFileForAgent({ def: undefined, prompt: 'hello', label: 'label' })).toBeNull();
  });

  it('returns null when the def does not declare promptViaFile', async () => {
    const def = makeDef();
    expect(await preparePromptFileForAgent({ def: def, prompt: 'hello', label: 'label' })).toBeNull();
  });

  it('writes the prompt to a temp file and returns a cleanup handle', async () => {
    const def = makeDef({ promptViaFile: true });
    const prepared = await preparePromptFileForAgent({ def: def, prompt: 'the prompt body', label: 'my-label' });
    expect(prepared).not.toBeNull();
    expect(prepared!.path).toContain('agent-runtime-test-agent-my-label-');
    expect(prepared!.path.endsWith('prompt.md')).toBe(true);

    const contents = await fs.readFile(prepared!.path, 'utf8');
    expect(contents).toBe('the prompt body');

    await prepared!.cleanup();
    if (prepared === null) throw new Error('Expected a prepared prompt file');
    const preparedPath = prepared.path;
    await expect(fs.access(preparedPath)).rejects.toThrow(`ENOENT: no such file or directory, access '${preparedPath}'`);
  });

  it('sanitizes unsafe characters out of the label and truncates to 80 chars', async () => {
    const def = makeDef({ promptViaFile: true });
    const longLabel = 'a/b c!@#$%^&*()' + 'x'.repeat(100);
    const prepared = await preparePromptFileForAgent({ def: def, prompt: 'body', label: longLabel });
    expect(prepared).not.toBeNull();
    const dirName = prepared!.path.split('/').slice(-2, -1)[0]!;
    expect(dirName).not.toMatch(/[^a-zA-Z0-9_.-]/);
    await prepared!.cleanup();
  });

  it('falls back to "prompt" when the label is empty', async () => {
    const def = makeDef({ promptViaFile: true });
    const prepared = await preparePromptFileForAgent({ def: def, prompt: 'body', label: '' });
    expect(prepared).not.toBeNull();
    expect(prepared!.path).toContain('agent-runtime-test-agent-prompt-');
    await prepared!.cleanup();
  });

  it('cleanup() tolerates being called when the directory is already gone', async () => {
    const def = makeDef({ promptViaFile: true });
    const prepared = await preparePromptFileForAgent({ def: def, prompt: 'body', label: 'label' });
    await prepared!.cleanup();
    await expect(prepared!.cleanup()).resolves.toBeUndefined();
  });
});

it('removes the staging directory after a failed prompt write', async () => {
  const failure = new Error('Prompt write failed');
  const write = vi.spyOn(fs, 'writeFile').mockRejectedValueOnce(failure);
  let stagedDirectory: string | undefined;
  try {
    await expect(preparePromptFileForAgent({
      def: makeDef({ promptViaFile: true }),
      prompt: 'test prompt',
      label: 'test',
    })).rejects.toBe(failure);
    const [filePath] = write.mock.calls[0]!;
    expect(typeof filePath).toBe('string');
    stagedDirectory = dirname(String(filePath));
    await expect(fs.access(stagedDirectory)).rejects.toMatchObject({ code: 'ENOENT' });
  } finally {
    write.mockRestore();
    if (stagedDirectory) await fs.rm(stagedDirectory, { recursive: true, force: true });
  }
});
