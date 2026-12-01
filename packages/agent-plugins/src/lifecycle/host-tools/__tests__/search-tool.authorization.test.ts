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

test('search keeps the first installed digest and isolates unreadable skills and broken plugins without a custom reporter', async () => {
  const packageRoot = await mkdtemp(path.join(os.tmpdir(), 'search-isolation-'));
  try {
    await writeFile(path.join(packageRoot, 'plugin.json'), JSON.stringify({ name: 'fixture' }));
    const base = { packageRoot, archiveDigest: 'first', files: [], skills: [] };
    const scoped: AgentPluginHostToolPorts = { ...ports,
      layout: { forWorkspace: () => ({ root: packageRoot, pluginPackagesDir: unexpected }) },
      lifecycle: { ...ports.lifecycle, listInstalledPlugins: async () => [
        { ...base, pluginId: 'broken', packageRoot: '/missing-broken' },
        { ...base, pluginId: 'retained', skills: [{ name: 'unreadable', skillPath: 'skills/unreadable/SKILL.md' }] },
        { ...base, pluginId: 'retained', archiveDigest: 'duplicate' },
      ], readInstalledMcpServerIds: async ({ packageRoot: root }) => {
        if (root !== packageRoot) throw new Error('broken plugin');
        return ['safe-mcp'];
      }, readInstalledSkillMarkdown: async () => { throw new Error('skill unreadable'); } },
      activations: { ...ports.activations, isAgentPluginActive: () => true },
    };
    const candidates = await loadAgentPluginSearchCandidates({ workspaceId: 'workspace-a', ports: scoped });
    expect(candidates.map(({ pluginId, archiveDigest, skills, mcpServerIds }) => ({ pluginId, archiveDigest, skills, mcpServerIds })))
      .toEqual([{ pluginId: 'retained', archiveDigest: 'first', skills: [], mcpServerIds: ['safe-mcp'] }]);
  } finally { await rm(packageRoot, { recursive: true, force: true }); }
});

test('search registration retains the host approval classification', async () => {
  const approval = { class: 'read' as const, confirmation: 'direct' as const };
  const [registration] = buildAgentPluginSearchRegistrations({ workspaceId: 'workspace-a', requirePermission: async () => {},
    ports: { ...ports, metadata: { search_agent_plugin_local: { approval } },
      layout: { forWorkspace: () => ({ root: '/empty-workspace', pluginPackagesDir: unexpected }) } },
  });
  expect(registration!.descriptor.metadata?.approval).toEqual(approval);
  expect(await registration!.handler({ executionId: 'metadata', run: { id: 'run' }, principal: { id: 'owner' }, input: {}, signal: new AbortController().signal }))
    .toEqual({ matches: [], totalInstalled: 0, totalMatches: 0, nextOffset: null });
});

test.each([0, 1, 2])('search keeps readable skills and the provider link when skill %s fails', async badIndex => {
  const packageRoot = await mkdtemp(path.join(os.tmpdir(), 'search-provider-'));
  try {
    await writeFile(path.join(packageRoot, 'plugin.json'), JSON.stringify({ name: 'mail', extensions: { jini: { id: 'publisher/mail', providerPlugin: 'mail-provider' } } }));
    const skills = ['compose', 'deliver', 'archive'].map(name => ({ name, skillPath: `skills/${name}/SKILL.md` }));
    const failure = new Error('skill cannot be read');
    const readInstalledSkillMarkdown = vi.fn<AgentPluginHostToolPorts['lifecycle']['readInstalledSkillMarkdown']>(async ({ packageRoot: root, skillPath }) => {
      if (root !== packageRoot) throw new Error('wrong package root');
      const index = skills.findIndex(skill => skill.skillPath === skillPath);
      if (index === -1) throw new Error('unexpected skill path');
      if (index === badIndex) throw failure;
      return `# ${skills[index]!.name}\nUseful ${skills[index]!.name} instructions.`;
    });
    const warn = vi.fn<NonNullable<AgentPluginHostToolPorts['report']>['warn']>();
    const candidates = await loadAgentPluginSearchCandidates({ workspaceId: 'workspace-a', ports: {
      ...ports, layout: { forWorkspace: () => ({ root: packageRoot, pluginPackagesDir: unexpected }) }, report: { warn },
      lifecycle: { ...ports.lifecycle, listInstalledPlugins: async () => [{ pluginId: 'mail', packageRoot, archiveDigest: 'mail-digest', files: [], skills }],
        readInstalledSkillMarkdown, readInstalledMcpServerIds: async () => ['mail-mcp'] },
      readFrontmatterField: () => undefined,
      activations: { ...ports.activations, isAgentPluginActive: () => true },
    } });
    expect(candidates.map(({ pluginId, id, providerPlugin, skills, mcpServerIds }) => ({ pluginId, id, providerPlugin, skills, mcpServerIds }))).toEqual([{
      pluginId: 'mail', id: 'publisher/mail', providerPlugin: 'mail-provider', mcpServerIds: ['mail-mcp'],
      skills: skills.filter((_, index) => index !== badIndex).map(({ name }) => ({ name, summary: `Useful ${name} instructions.` })),
    }]);
    expect(readInstalledSkillMarkdown.mock.calls).toEqual(skills.map(({ skillPath }) => [{ packageRoot, skillPath }]));
    expect(warn.mock.calls).toEqual([[{ message: 'Plugin skill could not be read; skipped from search.' }, { error: failure }]]);
  } finally { await rm(packageRoot, { recursive: true, force: true }); }
});
