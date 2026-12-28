import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, test, vi } from "vitest";
import { buildAgentPluginSearchRegistrations, loadAgentPluginSearchCandidates } from "../search-tool.js";
import type { AgentPluginHostToolPorts } from "../ports.js";

const unexpected = () => { throw new Error("unexpected port call"); };
const layoutReads: unknown[] = [];
const ports: AgentPluginHostToolPorts = {
  layout: { forWorkspace: input => {
    layoutReads.push(input);
    return { root: "/workspace", pluginPackagesDir: unexpected };
  } },
  lifecycle: {
    listInstalledPlugins: async () => [],
    readBundledAgentPluginDigests: async () => new Map(),
    preferBundledAgentPluginDigests: ({ installed }) => installed,
    isInstalledDigestPresent: unexpected,
    readInstalledSkillMarkdown: unexpected,
    readInstalledSkillFile: unexpected,
    readInstalledMcpServerIds: unexpected,
    rankInstalledAgentPlugins: unexpected,
    normalizePackageEntryPath: unexpected,
  },
  activations: {
    readAgentPluginActivations: async () => ({ schemaVersion: 1, plugins: {} }),
    filterActiveAgentPlugins: unexpected,
    isAgentPluginActive: unexpected,
    resolveAgentPluginActivation: unexpected,
  },
  memory: { pluginMemory: unexpected, appendNotes: unexpected },
  permissions: { use: "workspace.plugins.use", enable: "workspace.plugins.enable" },
  readFrontmatterField: unexpected,
};

test('search uses the host catalog and current enablement without reading the activation store', async () => {
  const candidate = { pluginId: 'weather', id: 'weather', provides: [], enabled: false, keywords: [], skills: [], mcpServerIds: [] };
  const list = vi.fn(async () => [candidate]);
  const isEnabled = vi.fn(async () => true);
  const [registration] = buildAgentPluginSearchRegistrations({ workspaceId: 'workspace-a', ports: {
    permissions: { use: 'workspace.plugins.use' }, lifecycle: { rankInstalledAgentPlugins: unexpected },
  }, requirePermission: async () => {} }, { list, isEnabled });
  await expect(registration!.handler({ executionId: 'host-search', run: { id: 'run-1' }, principal: { id: 'allowed' },
    input: {}, signal: new AbortController().signal })).resolves.toMatchObject({ matches: [{ pluginId: 'weather', enabled: true }] });
  expect(list).toHaveBeenCalledExactlyOnceWith({ workspaceId: 'workspace-a' });
  expect(isEnabled).toHaveBeenCalledExactlyOnceWith({ workspaceId: 'workspace-a', pluginId: 'weather' });
});

test("search checks the principal's configured use permission before reading the workspace", async () => {
  const denial = new Error("plugin search denied");
  const checks: unknown[] = [];
  const registration = buildAgentPluginSearchRegistrations({ workspaceId: "workspace-a", ports,
    requirePermission: async (input, entity) => {
      checks.push({ input, entity });
      if (input.principalId === "denied") throw denial;
    },
  })[0]!;
  const context = { executionId: "search-1", run: { id: "run-1" }, input: {}, signal: new AbortController().signal };
  await assert.rejects(registration.handler({ ...context, principal: { id: "denied" } }),
    actual => actual === denial, "the denied principal receives the injected denial");
  assert.deepEqual(layoutReads, [], "denial happens before the workspace layout read");
  const result = await registration.handler({ ...context, principal: { id: "allowed" } });
  assert.deepEqual(result, { matches: [], totalInstalled: 0, totalMatches: 0, nextOffset: null },
    "the allowed principal receives the empty search page");
  assert.deepEqual(layoutReads, [{ workspaceId: "workspace-a" }], "only the allowed search reads the workspace layout");
  assert.deepEqual(checks, [
    { input: { workspaceId: "workspace-a", principalId: "denied", permission: ports.permissions.use },
      entity: { entityType: "workspace", entityId: "workspace-a" } },
    { input: { workspaceId: "workspace-a", principalId: "allowed", permission: ports.permissions.use },
      entity: { entityType: "workspace", entityId: "workspace-a" } },
  ], "both principals are checked for the configured use permission in the same workspace");
});

test("search omits absent metadata and preserves display and dependency field order", async () => {
  const packageRoot = await mkdtemp(path.join(os.tmpdir(), "search-fields-"));
  try {
    await writeFile(path.join(packageRoot, "plugin.json"), JSON.stringify({ name: "metadata", version: "1.0.0", description: "identity fixture" }));
    const candidates = await loadAgentPluginSearchCandidates({
      workspaceId: "workspace-a",
      ports: {
        ...ports,
        lifecycle: {
          ...ports.lifecycle,
          listInstalledPlugins: async () => [
            { pluginId: "sparse", packageRoot, archiveDigest: "digest-17", files: [], skills: [] },
            { pluginId: "full", packageRoot, archiveDigest: "digest-29", files: [], skills: [],
              displayName: "", summary: "summary-41", version: "2.3.5", description: "description-53", requires: [], companions: ["peer-67"] },
          ],
          readInstalledMcpServerIds: async () => [],
        },
        activations: { ...ports.activations, isAgentPluginActive: () => true },
      },
    });
    expect(candidates).toHaveLength(2);
    const [sparse, full] = candidates;
    expect(Object.keys(sparse!).filter(key => ["displayName", "summary", "version", "description", "requires", "companions"].includes(key))).toEqual([]);
    expect(Object.keys(sparse!).slice(0, 5)).toEqual(["pluginId", "id", "provides", "keywords", "enabled"]);
    expect(full).toMatchObject({ displayName: "", summary: "summary-41", version: "2.3.5", description: "description-53", requires: [], companions: ["peer-67"] });
    expect(Object.keys(full!).slice(0, 11)).toEqual([
      "pluginId", "displayName", "summary", "version", "description", "id", "provides", "requires", "companions", "keywords", "enabled",
    ]);
  } finally {
    await rm(packageRoot, { recursive: true, force: true });
  }
});

test.each([-1, 0.5, Number.MAX_SAFE_INTEGER + 1])("refuses invalid search offset %d before looking up the workspace", async offset => {
  const called: unknown[] = [];
  const [registration] = buildAgentPluginSearchRegistrations({
    workspaceId: "workspace-a", ports, requirePermission: async (...inputs) => { called.push(inputs); },
  });
  await expect(registration!.handler({
    executionId: "invalid-page", run: { id: "run-1" }, principal: { id: "allowed" },
    input: { offset }, signal: new AbortController().signal,
  })).rejects.toThrow("offset must be a non-negative safe integer");
  expect(called).toEqual([]);
});

test("ranks the complete catalog before applying the requested page limit", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "search-ranking-"));
  try {
    await writeFile(path.join(root, "plugin.json"), JSON.stringify({ name: "fixture", extensions: { jini: { id: "publisher/mail" } } }));
    const plugin = { packageRoot: root, archiveDigest: "a", files: [], skills: [] };
    const reads: Array<{ query: string; limit: number; ids: string[] }> = [];
    const testPorts: AgentPluginHostToolPorts = {
      ...ports, layout: { forWorkspace: () => ({ root, pluginPackagesDir: unexpected }) },
      lifecycle: {
        ...ports.lifecycle,
        listInstalledPlugins: async ({ workspaceRoot }) => {
          assert.equal(workspaceRoot, root);
          return [
            { ...plugin, pluginId: "gamma", description: "Plain entry" },
            { ...plugin, pluginId: "alpha", description: "Another entry" },
            { ...plugin, pluginId: "beta", description: "Quarterly reports and notices" },
          ];
        },
        readInstalledMcpServerIds: async () => [],
        rankInstalledAgentPlugins: ({ query, candidates, limit }) => {
          reads.push({ query, limit, ids: candidates.map(candidate => candidate.pluginId) });
          return candidates.filter(candidate => candidate.description?.includes(query)).map(candidate => ({ ...candidate, score: 3 })).slice(0, limit);
        },
      },
      activations: { ...ports.activations, isAgentPluginActive: () => true },
    };
    const [registration] = buildAgentPluginSearchRegistrations({
      workspaceId: "workspace-a", ports: testPorts, requirePermission: async () => {},
    });
    await expect(registration!.handler({
      executionId: "ranked-page", run: { id: "run-1" }, principal: { id: "allowed" },
      input: { query: "Quarterly", limit: 1 }, signal: new AbortController().signal,
    })).resolves.toEqual({
      matches: [{ pluginId: "beta", id: "publisher/mail", enabled: true, description: "Quarterly reports and notices" }],
      totalInstalled: 3, totalMatches: 1, nextOffset: null,
    });
    expect(reads).toEqual([{ query: "Quarterly", limit: 3, ids: ["gamma", "alpha", "beta"] }]);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('search registration retains the host discovery metadata and still enforces permission', async () => {
  const metadata = { search: { keywords: 'installed workspace integrations' } };
  const requirePermission = vi.fn(async () => { throw new Error('search refused'); });
  const [registration] = buildAgentPluginSearchRegistrations({
    workspaceId: 'workspace-a', ports: { ...ports, metadata: { search_agent_plugin_local: metadata } }, requirePermission,
  });
  expect(registration!.descriptor.metadata).toEqual({
    ...metadata, title: 'Find installed plugins',
    search: { ...metadata.search, queries: [
      'Which installed plugin can help deploy a web app?',
      'Find a local plugin for accessibility guidance.',
      'Show me the plugins already installed here.',
    ] },
  });
  expect(registration!.descriptor.readOnly).toBe(true);
  await expect(registration!.handler({ executionId: 'metadata-search', run: { id: 'run' }, principal: { id: 'reader' }, input: {}, signal: new AbortController().signal }))
    .rejects.toThrow('search refused');
  expect(requirePermission.mock.calls).toEqual([[{ workspaceId: 'workspace-a', principalId: 'reader', permission: 'workspace.plugins.use' }, { entityType: 'workspace', entityId: 'workspace-a' }]]);
});

test('search keeps the first digest, skips broken content with safe default diagnostics, and preserves provider ownership', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'search-isolation-'));
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  try {
    await writeFile(path.join(root, 'plugin.json'), JSON.stringify({ name: 'fixture', extensions: { jini: { id: 'publisher/docs', providerPlugin: 'provider-docs' } } }));
    const base = { packageRoot: root, archiveDigest: 'first-digest', files: [], skills: [] };
    const readInstalledMcpServerIds = vi.fn<AgentPluginHostToolPorts['lifecycle']['readInstalledMcpServerIds']>(async ({ packageRoot }) => {
      if (packageRoot === path.join(root, 'broken')) throw new Error('private MCP failure');
      if (packageRoot !== root) throw new Error('wrong package');
      return ['docs'];
    });
    const candidates = await loadAgentPluginSearchCandidates({ workspaceId: 'workspace-a', ports: {
      ...ports, lifecycle: { ...ports.lifecycle, readInstalledMcpServerIds,
        listInstalledPlugins: async () => [
          { ...base, pluginId: 'first', skills: [{ name: 'bad', skillPath: 'bad.md' }, { name: 'good', skillPath: 'good.md' }] },
          { ...base, pluginId: 'first', archiveDigest: 'later-digest' },
          { ...base, pluginId: 'broken', packageRoot: path.join(root, 'broken') },
          { ...base, pluginId: 'last' },
        ],
        readInstalledSkillMarkdown: async ({ skillPath }) => {
          if (skillPath === 'bad.md') throw new Error('private skill failure');
          if (skillPath !== 'good.md') throw new Error('wrong skill');
          return '# Docs\n\nWrite a brief.';
        },
      }, activations: { ...ports.activations, isAgentPluginActive: () => true }, readFrontmatterField: () => undefined,
    } });
    expect(candidates.map(({ pluginId, archiveDigest, skills, providerPlugin }) => ({ pluginId, archiveDigest, skills, providerPlugin }))).toEqual([
      { pluginId: 'first', archiveDigest: 'first-digest', skills: [{ name: 'good', summary: 'Write a brief.' }], providerPlugin: 'provider-docs' },
      { pluginId: 'last', archiveDigest: 'first-digest', skills: [], providerPlugin: 'provider-docs' },
    ]);
    expect(readInstalledMcpServerIds.mock.calls).toEqual([[{ packageRoot: root }], [{ packageRoot: path.join(root, 'broken') }], [{ packageRoot: root }]]);
    expect(warn.mock.calls).toEqual([
      ['[agent-plugins] Plugin skill could not be read; skipped from search.', 'Error'],
      ['[agent-plugins] Plugin excluded from search.', 'Error'],
    ]);
  } finally { warn.mockRestore(); await rm(root, { recursive: true, force: true }); }
});

test("search reports a plugin off for the run's scope, and every plugin off when the scope cannot be read", async () => {
  const candidate = (pluginId: string) => ({ pluginId, id: pluginId, provides: [], enabled: true, keywords: [], skills: [], mcpServerIds: [] });
  const warn = vi.fn();
  const enabledFor = async (runId: string) => {
    const [registration] = buildAgentPluginSearchRegistrations({ workspaceId: 'workspace-a', ports: { ...ports, report: { warn },
      activations: { ...ports.activations, readScopeDisabledPlugins: async ({ pluginScope }) => {
        if (pluginScope === 'broken') throw new Error('unreadable');
        return new Set(['weather']);
      } },
    }, requirePermission: async () => {} }, { list: async () => [candidate('notes'), candidate('weather')], scopeFor: ({ run }) => run.id });
    const result = await registration!.handler({ executionId: 'scoped-search', run: { id: runId }, principal: { id: 'allowed' },
      input: {}, signal: new AbortController().signal }) as { matches: { pluginId: string; enabled: boolean }[] };
    return result.matches.map(({ pluginId, enabled }) => [pluginId, enabled]);
  };

  await expect(enabledFor('app-a')).resolves.toEqual([['notes', true], ['weather', false]]);
  expect(warn).not.toHaveBeenCalled();
  await expect(enabledFor('broken')).resolves.toEqual([['notes', false], ['weather', false]]);
  expect(warn).toHaveBeenCalledTimes(1);
});

test('adds host-visible summaries only to enabled installed plugins after authorization', async () => {
  const candidate = { pluginId: 'weather', enabled: true, keywords: [], skills: [], mcpServerIds: [] };
  const skill = { name: 'Radar', summary: 'Read a radar chart' };
  const extraSkills = vi.fn(async () => new Map([
    ['weather', [skill]], ['disabled', [skill]], ['missing', [skill]],
  ]));
  const deny = new Error('denied');
  const rankInstalledAgentPlugins: AgentPluginHostToolPorts['lifecycle']['rankInstalledAgentPlugins'] = ({ candidates }) => {
    expect(candidates.map(item => [item.pluginId, item.skills])).toEqual([['weather', [skill]], ['disabled', []]]);
    return [{ ...candidates[0]!, score: 1 }];
  };
  const [registration] = buildAgentPluginSearchRegistrations({ workspaceId: 'workspace-a', ports: {
    permissions: { use: 'workspace.plugins.use' }, lifecycle: { rankInstalledAgentPlugins },
  }, requirePermission: async ({ principalId }) => { if (principalId === 'denied') throw deny; } }, {
    list: async () => [candidate, { ...candidate, pluginId: 'disabled', enabled: false }], extraSkills,
  });
  const signal = new AbortController().signal;
  const context = { executionId: 'host-search', run: { id: 'run-1' }, input: { query: 'radar' }, signal };
  await expect(registration!.handler({ ...context, principal: { id: 'denied' } })).rejects.toThrow(deny);
  expect(extraSkills).not.toHaveBeenCalled();
  await expect(registration!.handler({ ...context, principal: { id: 'allowed' } })).resolves.toMatchObject({
    matches: [{ pluginId: 'weather' }], totalInstalled: 2,
  });
  expect(extraSkills).toHaveBeenCalledExactlyOnceWith({
    workspaceId: 'workspace-a', principalId: 'allowed', pluginScope: undefined,
  }, { signal });
});
