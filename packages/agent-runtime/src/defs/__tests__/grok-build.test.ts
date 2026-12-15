import { describe, expect, it } from 'vitest';
import { grokBuildAgentDef, parseGrokBuildModels } from '../grok-build/index.js';
import { DEFAULT_MODEL_OPTION } from '../shared.js';
import { cliOutputDiscoveryDeps, discoveryContext } from './discovery-fakes.js';

describe('parseGrokBuildModels', () => {
  it('returns just the default option when nothing matches', () => {
    expect(parseGrokBuildModels({ stdout: '' })).toEqual([DEFAULT_MODEL_OPTION]);
    expect(parseGrokBuildModels({ stdout: 'You are logged in with grok.com\nStatus: ok' })).toEqual([
      DEFAULT_MODEL_OPTION,
    ]);
  });

  it('extracts bare grok-* ids', () => {
    expect(parseGrokBuildModels({ stdout: 'grok-4.3' })).toEqual([
      DEFAULT_MODEL_OPTION,
      { id: 'grok-4.3', label: 'grok-4.3', identityKind: 'concrete' },
    ]);
  });

  it('extracts bullet-prefixed ids with "*" and "-" markers', () => {
    const stdout = '* grok-4.3 (default)\n- grok-4.20-reasoning';
    expect(parseGrokBuildModels({ stdout: stdout })).toEqual([
      DEFAULT_MODEL_OPTION,
      { id: 'grok-4.3', label: 'grok-4.3', identityKind: 'concrete' },
      { id: 'grok-4.20-reasoning', label: 'grok-4.20-reasoning', identityKind: 'concrete' },
    ]);
  });

  it('matches case-insensitively', () => {
    expect(parseGrokBuildModels({ stdout: 'GROK-4.3' })).toEqual([
      DEFAULT_MODEL_OPTION,
      { id: 'GROK-4.3', label: 'GROK-4.3', identityKind: 'concrete' },
    ]);
  });

  it('de-dupes repeated ids while preserving order', () => {
    const stdout = 'grok-4.3\ngrok-4.3\ngrok-build';
    expect(parseGrokBuildModels({ stdout: stdout })).toEqual([
      DEFAULT_MODEL_OPTION,
      { id: 'grok-4.3', label: 'grok-4.3', identityKind: 'concrete' },
      { id: 'grok-build', label: 'grok-build', identityKind: 'routing-mode' },
    ]);
  });
});

describe('grokBuildAgentDef.buildArgs', () => {
  it('throws when runtimeContext.promptFilePath is missing', () => {
    expect(() => grokBuildAgentDef.buildArgs({ prompt: 'hi', imagePaths: [] }, { extraAllowedDirs: [], options: {}, runtimeContext: {} })).toThrow(
      /requires runtimeContext.promptFilePath/,
    );
  });

  it('builds the minimal argv with just the prompt file when no model/reasoning is given', () => {
    const args = grokBuildAgentDef.buildArgs({ prompt: 'hi', imagePaths: [] }, { extraAllowedDirs: [], options: {}, runtimeContext: { promptFilePath: '/tmp/p.txt' } });
    expect(args).toEqual(['--prompt-file', '/tmp/p.txt']);
  });

  it('adds --model when a non-default model is selected', () => {
    const args = grokBuildAgentDef.buildArgs({ prompt: 'hi', imagePaths: [] }, { extraAllowedDirs: [], options: { model: 'grok-4.3' }, runtimeContext: { promptFilePath: '/tmp/p.txt' } }
    );
    expect(args).toEqual(['--prompt-file', '/tmp/p.txt', '--model', 'grok-4.3']);
  });

  it('omits --model when the model is the synthetic default id', () => {
    const args = grokBuildAgentDef.buildArgs({ prompt: 'hi', imagePaths: [] }, { extraAllowedDirs: [], options: { model: DEFAULT_MODEL_OPTION.id }, runtimeContext: { promptFilePath: '/tmp/p.txt' } }
    );
    expect(args).toEqual(['--prompt-file', '/tmp/p.txt']);
  });

  it('adds --effort when reasoning is set and the model name contains "reasoning"', () => {
    const args = grokBuildAgentDef.buildArgs({ prompt: 'hi', imagePaths: [] }, { extraAllowedDirs: [], options: { model: 'grok-4.20-reasoning', reasoning: 'high' }, runtimeContext: { promptFilePath: '/tmp/p.txt' } }
    );
    expect(args).toEqual([
      '--prompt-file',
      '/tmp/p.txt',
      '--model',
      'grok-4.20-reasoning',
      '--effort',
      'high',
    ]);
  });

  it('omits --effort when reasoning is set but there is no model selected', () => {
    const args = grokBuildAgentDef.buildArgs({ prompt: 'hi', imagePaths: [] }, { extraAllowedDirs: [], options: { reasoning: 'high' }, runtimeContext: { promptFilePath: '/tmp/p.txt' } }
    );
    expect(args).toEqual(['--prompt-file', '/tmp/p.txt']);
  });

  it('omits --effort when the model is the synthetic default id', () => {
    const args = grokBuildAgentDef.buildArgs({ prompt: 'hi', imagePaths: [] }, { extraAllowedDirs: [], options: { model: DEFAULT_MODEL_OPTION.id, reasoning: 'high' }, runtimeContext: { promptFilePath: '/tmp/p.txt' } }
    );
    expect(args).toEqual(['--prompt-file', '/tmp/p.txt']);
  });

  it('omits --effort when the model is the literal "grok-build" id', () => {
    const args = grokBuildAgentDef.buildArgs({ prompt: 'hi', imagePaths: [] }, { extraAllowedDirs: [], options: { model: 'grok-build', reasoning: 'high' }, runtimeContext: { promptFilePath: '/tmp/p.txt' } }
    );
    expect(args).toEqual(['--prompt-file', '/tmp/p.txt', '--model', 'grok-build']);
  });

  it('omits --effort when the model does not mention "reasoning"', () => {
    const args = grokBuildAgentDef.buildArgs({ prompt: 'hi', imagePaths: [] }, { extraAllowedDirs: [], options: { model: 'grok-4.3', reasoning: 'high' }, runtimeContext: { promptFilePath: '/tmp/p.txt' } }
    );
    expect(args).toEqual(['--prompt-file', '/tmp/p.txt', '--model', 'grok-4.3']);
  });

  // A reasoning model always gets an explicit level: a legacy, unknown or missing pick names the
  // default the picker preselects (xAI's documented `reasoning_effort` default, "high").
  it.each([{ reasoning: 'max' }, { reasoning: 'default' }, { reasoning: '' }, { reasoning: 'nonsense' }, {}])(
    'passes the default --effort high to a reasoning model for %j',
    (extra) => {
      const args = grokBuildAgentDef.buildArgs({ prompt: 'hi', imagePaths: [] }, { extraAllowedDirs: [], options: { model: 'grok-4.20-reasoning', ...extra }, runtimeContext: { promptFilePath: '/tmp/p.txt' } });
      expect(args).toEqual(['--prompt-file', '/tmp/p.txt', '--model', 'grok-4.20-reasoning', '--effort', 'high']);
    },
  );

  it.each(['low', 'medium', 'high', 'xhigh'])('passes the picker level %s through to --effort on a reasoning model', (reasoning) => {
    const args = grokBuildAgentDef.buildArgs({ prompt: 'hi', imagePaths: [] }, { extraAllowedDirs: [], options: { model: 'grok-4.20-reasoning', reasoning }, runtimeContext: { promptFilePath: '/tmp/p.txt' } });
    expect(args.slice(-2)).toEqual(['--effort', reasoning]);
  });

  it('defaults extra args and options params when omitted', () => {
    const args = grokBuildAgentDef.buildArgs({ prompt: 'hi', imagePaths: [] }, { runtimeContext: {
      promptFilePath: '/tmp/p.txt',
    } });
    expect(args).toEqual(['--prompt-file', '/tmp/p.txt']);
  });
});

describe('grokBuildAgentDef shape', () => {
  it('declares the expected static metadata and uses its registered model parser', async () => {
    expect(grokBuildAgentDef.id).toBe('grok-build');
    expect(grokBuildAgentDef.bin).toBe('grok');
    const stdout = '* grok-4.3\n* grok-build';
    const catalog = await grokBuildAgentDef.discoverModels({ context: discoveryContext }, { deps: cliOutputDiscoveryDeps({ stdout }) });
    expect(catalog.freshness).toBe('fresh');
    expect(catalog.models).toEqual(parseGrokBuildModels({ stdout }).filter(model => model.id !== DEFAULT_MODEL_OPTION.id));
    expect(grokBuildAgentDef.fallbackModels).toContainEqual(DEFAULT_MODEL_OPTION);
    expect(grokBuildAgentDef.promptViaFile).toBe(true);
    expect(grokBuildAgentDef.streamFormat).toBe('plain');
    expect(grokBuildAgentDef.reasoningOptions?.map((r) => r.id)).toEqual(['low', 'medium', 'high', 'xhigh']);
    expect(grokBuildAgentDef.reasoningOptions?.map((r) => r.label)).toEqual(['Low', 'Medium', 'High', 'XHigh']);
    expect(grokBuildAgentDef.defaultReasoning).toBe('high');
  });
});
