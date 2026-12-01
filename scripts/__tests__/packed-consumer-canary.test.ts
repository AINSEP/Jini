import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { runPackedConsumerCanary, type ConsumerCommand } from '../lib/packed-consumer.js';

const providerContract: { requiredRuntime: string[]; requiredTypes: string[] } =
  JSON.parse(readFileSync(new URL('../testing/provider-public-surface.json', import.meta.url), 'utf8'));

function providerDeclarations(_required: Record<string, never>): string {
  return [
    ...providerContract.requiredRuntime.map(name => `export declare const ${name}: unknown;`),
    ...providerContract.requiredTypes.map(name => `export type ${name} = unknown;`),
  ].join('\n');
}

function harness(_required: Record<string, never>, optional: {
  install?: (required: { cwd: string }) => void;
  run?: () => string;
} = {}) {
  const commands: ConsumerCommand[] = [];
  let tarballDir = '';
  const buildAndPack = ({ rootNames, destDir }: { rootNames: readonly string[]; destDir: string }) => {
    tarballDir = destDir;
    expect(rootNames).toEqual(['@jini-ai/ui', '@jini-ai/agent-runtime']);
    return { closure: rootNames, tarballPathByName: new Map(rootNames.map(name =>
      [name, join(destDir, `${name.slice('@jini-ai/'.length)}.tgz`)])) };
  };
  const execute = (command: ConsumerCommand): string => {
    commands.push(command);
    if (command.command === 'npm') {
      for (const name of ['ui', 'agent-runtime']) mkdirSync(join(command.cwd, 'node_modules', '@jini-ai', name), { recursive: true });
      const ui = join(command.cwd, 'node_modules', '@jini-ai', 'ui');
      writeFileSync(join(ui, 'package.json'), JSON.stringify({ name: '@jini-ai/ui', type: 'module',
        exports: { '.': { types: './index.d.ts' } } }));
      writeFileSync(join(ui, 'index.d.ts'), 'export declare function Icon(): null; export type IconName = "check";');
      const runtime = join(command.cwd, 'node_modules', '@jini-ai', 'agent-runtime');
      writeFileSync(join(runtime, 'package.json'), JSON.stringify({ name: '@jini-ai/agent-runtime', type: 'module',
        exports: { '.': { types: './index.d.ts' } } }));
      writeFileSync(join(runtime, 'index.d.ts'), providerDeclarations({}));
      optional.install?.({ cwd: command.cwd });
      return '';
    }
    return optional.run?.() ?? 'PACKED_CONSUMER_FIXTURE_OK\n';
  };
  return { commands, options: { buildAndPack, execute }, tarballDir: () => tarballDir };
}

describe('packed downstream consumer canary', () => {
  it('installs only local Jini tarballs in a disposable consumer and runs it with plain Node', () => {
    const state = harness({}, { install: ({ cwd }) => {
      const manifest = JSON.parse(readFileSync(join(cwd, 'package.json'), 'utf8'));
      expect(Object.keys(manifest.dependencies)).toEqual(['@jini-ai/ui', '@jini-ai/agent-runtime']);
      for (const path of Object.values(manifest.dependencies)) expect(path).toMatch(/^file:.*\.tgz$/);
      expect(manifest.devDependencies).toBeUndefined();
      expect(readFileSync(join(cwd, 'consumer.mjs'), 'utf8')).toContain('@jini-ai/ui/core');
      expect(JSON.parse(readFileSync(join(cwd, 'provider-public-surface.json'), 'utf8'))).toMatchObject(providerContract);
    } });
    const report = runPackedConsumerCanary({ repoRoot: '/unused-checkout' }, state.options);
    expect(report.marker).toBe('PACKED_CONSUMER_OK');
    expect(report.packages).toEqual(['@jini-ai/ui', '@jini-ai/agent-runtime']);
    expect(report.packedTarballs).toHaveLength(2);
    expect(state.commands.map(command => [command.command, command.args])).toEqual([
      ['npm', ['install', '--no-audit', '--no-fund']],
      [process.execPath, ['consumer.mjs']],
    ]);
    expect(state.commands[1]?.env.NODE_PATH).toBe('');
    expect(state.commands[1]?.env.NODE_OPTIONS).toBe('');
    for (const command of state.commands) expect(existsSync(command.cwd)).toBe(false);
    expect(existsSync(state.tarballDir())).toBe(false);
  });

  it('rejects an install with a workspace symlink before the consumer runs', () => {
    const state = harness({}, { install: ({ cwd }) => {
      symlinkSync(cwd, join(cwd, 'node_modules', '@jini-ai', 'ui', 'workspace-link'), 'dir');
    } });
    expect(() => runPackedConsumerCanary({ repoRoot: '/unused-checkout' }, state.options))
      .toThrow(/packed-consumer: installed Jini package contains a symlink/);
    expect(state.commands).toHaveLength(1);
    expect(existsSync(state.commands[0]!.cwd)).toBe(false);
    expect(existsSync(state.tarballDir())).toBe(false);
  });

  it('cleans up both scratch directories after a failed installation', () => {
    const state = harness({}, { install: () => { throw new Error('npm fixture: installation failed'); } });
    expect(() => runPackedConsumerCanary({ repoRoot: '/unused-checkout' }, state.options))
      .toThrow('npm fixture: installation failed');
    expect(state.commands).toHaveLength(1);
    expect(existsSync(state.commands[0]!.cwd)).toBe(false);
    expect(existsSync(state.tarballDir())).toBe(false);
  });

  it('propagates consumer failure and cleans up without reporting success', () => {
    const state = harness({}, { run: () => { throw new Error('consumer fixture: endpoint assertion failed'); } });
    expect(() => runPackedConsumerCanary({ repoRoot: '/unused-checkout' }, state.options))
      .toThrow('consumer fixture: endpoint assertion failed');
    expect(existsSync(state.commands[1]!.cwd)).toBe(false);
    expect(existsSync(state.tarballDir())).toBe(false);
  });

  it('requires the fixture success marker even when Node exits successfully', () => {
    const state = harness({}, { run: () => 'unrelated output\n' });
    expect(() => runPackedConsumerCanary({ repoRoot: '/unused-checkout' }, state.options))
      .toThrow('packed-consumer: consumer did not report PACKED_CONSUMER_FIXTURE_OK');
    expect(existsSync(state.commands[1]!.cwd)).toBe(false);
  });

  it('cleans up when packing fails before installation starts', () => {
    const state = harness({});
    let destination = '';
    expect(() => runPackedConsumerCanary({ repoRoot: '/unused-checkout' }, {
      ...state.options, buildAndPack: ({ destDir }) => {
        destination = destDir;
        throw new Error('pack fixture: missing declaration');
      },
    })).toThrow('pack fixture: missing declaration');
    expect(state.commands).toEqual([]);
    expect(existsSync(destination)).toBe(false);
  });

  it('rejects the Icon test seam leaking through the installed declaration barrel', () => {
    const state = harness({}, { install: ({ cwd }) => {
      writeFileSync(join(cwd, 'node_modules', '@jini-ai', 'ui', 'index.d.ts'),
        'export declare function Icon(): null; export type IconName = "check"; export declare const ICON_RENDERERS: object;');
    } });
    expect(() => runPackedConsumerCanary({ repoRoot: '/unused-checkout' }, state.options))
      .toThrow('packed-consumer: @jini-ai/ui exposes internal ICON_RENDERERS');
    expect(state.commands).toHaveLength(1);
  });

  it('rejects an Icon API accidentally removed from the installed declaration barrel', () => {
    const state = harness({}, { install: ({ cwd }) => {
      writeFileSync(join(cwd, 'node_modules', '@jini-ai', 'ui', 'index.d.ts'), 'export declare function Icon(): null;');
    } });
    expect(() => runPackedConsumerCanary({ repoRoot: '/unused-checkout' }, state.options))
      .toThrow('packed-consumer: @jini-ai/ui is missing public IconName');
    expect(state.commands).toHaveLength(1);
  });

  it.each(['openAiLoopExitReason', 'OpenAiStreamState'])('rejects installed provider internal %s', name => {
    const state = harness({}, { install: ({ cwd }) => {
      writeFileSync(join(cwd, 'node_modules', '@jini-ai', 'agent-runtime', 'index.d.ts'),
        `${providerDeclarations({})}\nexport declare const ${name}: unknown;`);
    } });
    expect(() => runPackedConsumerCanary({ repoRoot: '/unused-checkout' }, state.options))
      .toThrow(`packed-consumer: @jini-ai/agent-runtime exposes internal ${name}`);
    expect(state.commands).toHaveLength(1);
    expect(existsSync(state.commands[0]!.cwd)).toBe(false);
    expect(existsSync(state.tarballDir())).toBe(false);
  });

  it.each(['runOpenAiToolTurn', 'AnthropicTurnOptions'])('rejects a missing installed provider API %s', name => {
    const state = harness({}, { install: ({ cwd }) => {
      const symbol = new RegExp(`\\b${name}\\b`);
      const declarations = providerDeclarations({}).split('\n').filter(line => !symbol.test(line));
      expect(declarations.join('\n')).not.toMatch(symbol);
      writeFileSync(join(cwd, 'node_modules', '@jini-ai', 'agent-runtime', 'index.d.ts'), declarations.join('\n'));
    } });
    expect(() => runPackedConsumerCanary({ repoRoot: '/unused-checkout' }, state.options))
      .toThrow(`packed-consumer: @jini-ai/agent-runtime is missing public ${name}`);
    expect(state.commands).toHaveLength(1);
    expect(existsSync(state.commands[0]!.cwd)).toBe(false);
    expect(existsSync(state.tarballDir())).toBe(false);
  });
});
