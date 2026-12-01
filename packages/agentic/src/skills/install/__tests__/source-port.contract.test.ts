import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { createSkillInstaller, createSkillLayout, createNodeSkillFilesystem, prepareSkillInstall, type SkillInstallDeps } from '../index.js';
import type { SkillInstallInput } from '@jini-ai/core/contracts/site/skills-install';

const url = 'https://skills.example.test/public/incident';
const ctx = { workspaceId: 'ws' };
const markdown = '---\nname: incident\ndescription: Respond to outages.\n---\nKeep these exact bytes.\n';
const upload = () => [{ path: 'SKILL.md', contentBase64: Buffer.from(markdown).toString('base64') }];

async function fixture(work: (required: { root: string; deps: SkillInstallDeps }) => Promise<void>) {
  const root = await mkdtemp(path.join(tmpdir(), 'skill-source-'));
  const layout = createSkillLayout({ root, stagingRoot: path.join(root, 'staging'), workspaceDirectory: 'workspaces', stateFileName: '.state.json' });
  const deps: SkillInstallDeps = {
    layout, filesystem: createNodeSkillFilesystem({}),
    archiveReader: { open: async () => { throw new Error('unexpected archive read'); } },
    yamlReader: { read: () => ({ name: 'incident', description: 'Respond to outages.' }) },
    ids: { next: () => 'toggle-1' }, toolId: ({ name }) => `skill_${name}`,
    toolSourceLoader: { load: async () => [] },
  };
  try { await work({ root, deps }); }
  finally { await rm(root, { recursive: true, force: true }); }
}

async function install({ deps, input, api = createSkillInstaller(deps) }: { deps: SkillInstallDeps; input: SkillInstallInput; api?: ReturnType<typeof createSkillInstaller> }) {
  return api.commitSkillInstall({ workspaceId: input.workspaceId, prepared: await prepareSkillInstall({ input, deps }) });
}

describe('shipping skill preparation and protected writes', () => {
  it('supports standalone preparation with the public ports and argument convention', () => fixture(async ({ root, deps }) => {
    const prepared = await prepareSkillInstall({ input: { ...ctx, files: upload() }, deps }, {});
    expect(prepared).toEqual({ toolId: 'skill_incident', name: 'incident', description: 'Respond to outages.', source: "uploaded", files: new Map([['SKILL.md', Buffer.from(markdown)]]) });
    expect(await readdir(root)).toEqual([]);
  }));

  it('rejects a retired URL field before using the legacy transport or uploaded files', () => fixture(async ({ root, deps }) => {
    const fetch = vi.fn(async () => Response.json({}));
    deps.fetch = fetch;
    const input = { ...ctx, files: upload(), url };
    await expect(install({ deps, input })).rejects.toThrow('A skill source provider is required for URL installation.');
    expect(fetch).not.toHaveBeenCalled();
    expect(await readdir(root)).toEqual([]);
  }));

  it('reports a missing legacy transport for githubUrl without a source provider', () => fixture(async ({ root, deps }) => {
    await expect(install({ deps, input: { ...ctx, githubUrl: 'https://github.com/o/r' } })).rejects.toThrow('A legacy GitHub fetch transport is required.');
    expect(await readdir(root)).toEqual([]);
  }));

  it('leaves upload installation independent of remote source configuration', () => fixture(async ({ deps }) => {
    const installed = await install({ deps, input: { ...ctx, files: upload() } });
    expect(installed.source).toBe('uploaded');
  }));

  it('leaves ZIP installation independent of remote source configuration', () => fixture(async ({ deps }) => {
    const bytes = Buffer.from(markdown);
    deps.archiveReader = { open: async () => ({
      entries: (async function* () { yield {
        path: 'SKILL.md', kind: 'file' as const, size: bytes.length,
        read: async function* () { yield bytes; },
      }; })(), close: () => {},
    }) };
    const installed = await install({ deps, input: { ...ctx, archiveBase64: '' } });
    expect(installed.source).toBe('uploaded');
  }));

  it('writes every file exclusively with mode 0o600, lists with includeDisabled, and removes staging even when publish fails', () => fixture(async ({ root, deps }) => {
    const real = deps.filesystem;
    const writes: unknown[] = [];
    const removes: unknown[] = [];
    const load = vi.spyOn(deps.toolSourceLoader, 'load');
    deps.filesystem = { ...real,
      writeFile: async (input) => { writes.push({ exclusive: input.exclusive, mode: input.mode, name: path.basename(input.path) }); return real.writeFile(input); },
      remove: async (input, options) => { removes.push(options); return real.remove(input, options); },
      rename: async () => { throw new Error('rename refused'); },
    };
    await expect(install({ deps, input: { ...ctx, files: upload() } })).rejects.toThrow('rename refused');
    expect(writes).toEqual([{ exclusive: true, mode: 0o600, name: 'SKILL.md' }, { exclusive: true, mode: 0o600, name: '.state.json' }]);
    expect(removes).toEqual([{ recursive: true, force: true }]);
    expect(load).toHaveBeenCalledWith(expect.objectContaining(ctx), { includeDisabled: true });
    expect(await readdir(path.join(root, 'staging'))).toEqual([]);
  }));

  it('a failed install does not wedge the per-root queue: the next install proceeds', () => fixture(async ({ deps }) => {
    const real = deps.filesystem;
    let fail = true;
    deps.filesystem = { ...real, rename: async (input) => { if (fail) { fail = false; throw new Error('once'); } return real.rename(input); } };
    const api = createSkillInstaller(deps);
    await expect(install({ deps, api, input: { ...ctx, files: upload() } })).rejects.toThrow('once');
    await expect(install({ deps, api, input: { ...ctx, files: upload() } })).resolves.toMatchObject({ toolId: 'skill_incident', enabled: true });
  }));

});
