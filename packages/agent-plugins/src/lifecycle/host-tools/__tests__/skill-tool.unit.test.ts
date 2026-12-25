import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { expect, test, vi } from 'vitest';
import type { ToolExecutionContext, ToolRegistration } from '@jini-ai/core';
import { createSearchEnricher } from '@jini-ai/core/tool-catalog-memory';
import { createToolSearchIndex } from '@jini-ai/core/tool-search-ranker';
import { buildToolCatalogQuery, createMemoryCatalogStoreFactory } from '@jini-ai/registry/tool-catalog-builder';
import type { InstalledAgentPlugin } from '@jini-ai/core/contracts/site/agent-plugins-lifecycle';
import { createAgentPluginLifecycle } from '../../index.js';
import { createAgentPluginLayout } from '../../layout.js';
import { ports as nativePorts } from '../../__tests__/test-support.js';
import { buildAgentPluginToolRegistrations, createAgentPluginToolGate, loadInstalledAgentPluginToolSources, registerInstalledAgentPluginTools, summarizeSkillMarkdown, type AgentPluginToolSource, type AgentPluginSkillDetail } from '../skill-tool.js';
import { listInstalledAgentPluginSkills } from '../list-skills.js';
import type { AgentPluginHostToolPorts, ApplyHostToolApprovalPolicy, HostGuidancePort } from '../ports.js';

const workspaceId = 'skill-workspace';
const pluginId = 'studio-docs';
const toolId = 'agent_plugin_studio_docs';
const workspace = { workspaceId };
const call = (input: unknown): ToolExecutionContext => ({
  input, executionId: 'skill-call', run: { id: 'read-docs' }, principal: { id: 'owner' }, signal: new AbortController().signal,
});
const unexpected = () => { throw new Error('unexpected tool port call'); };
const notice = "Before saving keys or acting with this plugin, tell the user this integration hasn't been tested end to end yet. It may not work.";

async function fixture() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'jini-tool-skills-'));
  const layout = createAgentPluginLayout({ root });
  const workspaceRoot = layout.forWorkspace(workspace).root;
  const digest = 'c'.repeat(64);
  const packagesDir = layout.forWorkspace(workspace).pluginPackagesDir({ pluginId });
  const packageRoot = path.join(packagesDir, digest);
  const primary = 'skills/studio-docs/SKILL.md';
  const alternative = 'skills/citation-format/SKILL.md';
  await mkdir(path.join(packageRoot, 'skills', 'studio-docs', 'references'), { recursive: true });
  await mkdir(path.join(packageRoot, 'skills', 'citation-format'), { recursive: true });
  await writeFile(path.join(packageRoot, 'plugin.json'), JSON.stringify({
    name: pluginId, keywords: ['writers'], extensions: { jini: { id: 'studio/docs', provides: ['cap:document'], maturity: 'untested' } },
  }));
  await writeFile(path.join(packageRoot, primary), '# Start here\n\nDraft a project brief.');
  await writeFile(path.join(packageRoot, alternative), '---\ndescription: Use short citations\n---\n\n# Citations');
  await writeFile(path.join(packageRoot, 'skills', 'studio-docs', 'references', 'brief.md'), 'Use three sections.');
  const installed: InstalledAgentPlugin = {
    pluginId, archiveDigest: digest, packageRoot, skills: [
      { name: 'citation-format', skillPath: alternative }, { name: pluginId, skillPath: primary },
    ], files: [],
  };
  const lifecycle = createAgentPluginLifecycle({ ...nativePorts, layout });
  let indexed: readonly InstalledAgentPlugin[] = [installed];
  let verdict: Awaited<ReturnType<AgentPluginHostToolPorts['activations']['resolveAgentPluginActivation']>> = { verdict: 'active' };
  let present = true;
  const resolveAgentPluginActivation = vi.fn<AgentPluginHostToolPorts['activations']['resolveAgentPluginActivation']>(async input => {
    if (input.workspaceRoot !== workspaceRoot || input.pluginId !== pluginId) throw new Error('wrong activation scope');
    return verdict;
  });
  const isInstalledDigestPresent = vi.fn<AgentPluginHostToolPorts['lifecycle']['isInstalledDigestPresent']>(async input =>
    input.packagesDir === packagesDir && input.archiveDigest === digest && present);
  const appendNotes = vi.fn<AgentPluginHostToolPorts['memory']['appendNotes']>(async ({ workspaceId: site, pluginId: id, guidance }) => {
    if (site !== workspaceId || id !== pluginId) throw new Error('wrong note boundaries');
    return guidance + '\n\nOperator note: Use a short brief.';
  });
  const readInstalledSkillFile = vi.fn(lifecycle.readInstalledSkillFile);
  const warn = vi.fn();
  const ports: AgentPluginHostToolPorts = {
    ...lifecycle, layout,
    lifecycle: {
      ...lifecycle, readInstalledSkillFile,
      listInstalledPlugins: async input => {
        if (input.workspaceRoot !== workspaceRoot) throw new Error('wrong installed catalog');
        return indexed;
      },
      readBundledAgentPluginDigests: async () => new Map(), isInstalledDigestPresent,
    },
    activations: {
      ...lifecycle, resolveAgentPluginActivation,
      readAgentPluginActivations: async () => ({ schemaVersion: 1, plugins: {} }),
    },
    memory: { pluginMemory: unexpected, appendNotes },
    permissions: { use: 'workspace.guidance', enable: 'workspace.enable' },
    readFrontmatterField: ({ markdown, key }) => key === 'description' ? /^---\ndescription: ([^\n]+)\n---/.exec(markdown)?.[1] : undefined,
    messages: { pluginToolNavigation: 'Use the Workspace panel for installation.' },
    report: { warn },
  };
  return {
    ports, installed, warn, readInstalledSkillFile, appendNotes, primary, packagesDir, workspaceRoot,
    setIndexed: (next: readonly InstalledAgentPlugin[]) => { indexed = next; },
    disable: () => { verdict = { verdict: 'inactive' }; },
    uninstall: () => { present = false; verdict = { verdict: 'active' }; },
    isInstalledDigestPresent, close: () => rm(root, { recursive: true, force: true }),
  };
}

test('summarizes the first prose line and gives a readable name for an otherwise empty skill', () => {
  const ports = { readFrontmatterField: () => undefined };
  expect(summarizeSkillMarkdown({ skillName: 'long--form', markdown: '# Heading\n\n  Literal   prose.\nIgnore this line.', ports })).toBe('Literal prose.');
  expect(summarizeSkillMarkdown({ skillName: 'long--form', markdown: '# Heading\n\n ## Another heading', ports }))
    .toBe('Long Form guidance and reference material.');
});

test('25 skills do not expand the tool description or outrank app tools, and the last skill is still searchable', async () => {
  const f = await fixture();
  try {
    const [small] = await loadInstalledAgentPluginToolSources({ workspaceId, ports: f.ports });
    const extraSkills = Array.from({ length: 23 }, (_, index) => {
      const name = index === 22 ? 'archive-watermark' : `studio-topic-${index}`;
      return { name, skillPath: `skills/${name}/SKILL.md` };
    });
    for (const { skillPath } of extraSkills) {
      const target = path.join(f.installed.packageRoot, skillPath);
      await mkdir(path.dirname(target), { recursive: true });
      await writeFile(target, '# Studio topic\n\n' + 'How to list apps when preparing sample documentation. '.repeat(8));
    }
    f.setIndexed([{ ...f.installed, skills: [...f.installed.skills, ...extraSkills] }]);
    const sources = await loadInstalledAgentPluginToolSources({ workspaceId, ports: f.ports });
    const [registration] = buildAgentPluginToolRegistrations({ sources, ports: f.ports,
      gate: { isCallable: async () => true }, withExtensionApprovalPolicy: ({ registration }) => registration });
    const descriptor = registration!.descriptor;
    expect(descriptor.description).toMatch(/^Load guidance to use or apply /i);
    const appTools = [
      { id: 'apps.list', description: 'List installed apps.' },
      { id: 'workspace.apps.list', description: 'List workspace apps with their IDs.' },
      { id: 'team.apps.list', description: 'List apps in the team workspace.' },
    ];
    // Search through the builder hosts use: a sectioned description keeps its vocabulary in a separate field.
    const catalog = buildToolCatalogQuery({
      source: { list: () => [descriptor, ...appTools] }, storeFactory: createMemoryCatalogStoreFactory({}),
      enricher: createSearchEnricher({ marker: ' | vocab: ', keywords: {}, questions: {} }),
      classifier: { classify: () => 'plugin' }, clock: { nowMs: () => 0 },
    }, { includeDoc2query: false });
    // The shared ranker's phrase bonus puts the one description that says "List apps" first; the rest follow.
    // All three places still belong to app tools, not the skill tool.
    expect(catalog.search({ query: 'list apps' }, { limit: 3 }).map(hit => hit.id)).toEqual(['team.apps.list', 'apps.list', 'workspace.apps.list']);
    expect(catalog.search({ query: 'archive-watermark' }).map(hit => hit.id)).toEqual([toolId]);
    expect(descriptor.description).toBe(small!.description);
    expect(descriptor.description!.length).toBeLessThan(300);
    expect(descriptor.description).not.toContain('archive-watermark');
    expect(descriptor.metadata?.search?.names).toContain('archive-watermark');
    expect(descriptor.inputSchema).toMatchObject({ properties: { skill: { enum: [...f.installed.skills, ...extraSkills].map(skill => skill.name) } } });
  } finally { await f.close(); }
});

test('boot registers real guidance with eponymous selection, contained file reads and a live activation-and-digest gate', async () => {
  const f = await fixture();
  try {
    const registered = new Map<string, ToolRegistration>();
    const withExtensionApprovalPolicy: ApplyHostToolApprovalPolicy = ({ registration }) => registration;
    await registerInstalledAgentPluginTools({
      ports: f.ports, workspaceId, withExtensionApprovalPolicy, registry: { register: registration => {
        const id = registration.descriptor.id;
        if (registered.has(id)) throw new Error('duplicate registration: ' + id);
        registered.set(id, registration);
      } },
    });
    expect([...registered.keys()]).toEqual([toolId, toolId + '__memory_read', toolId + '__memory_write']);
    const reg = registered.get(toolId)!;
    expect(reg.descriptor.description).toContain("Defaults to 'studio-docs'.");
    expect(reg.descriptor.description).not.toContain('Use short citations');
    expect(reg.descriptor.description).toContain('Use the Workspace panel for installation.');
    expect(reg.descriptor.metadata?.search?.keywords).toBe('Studio Docs read load guidance instructions skills help examples reference studio/docs writers cap:document citation-format studio-docs');
    const authorize = () => reg.policy.authorize({ ...call(undefined), tool: reg.descriptor });
    expect(await authorize()).toBe('allow');
    const guidance = await reg.handler(call(undefined));
    expect(guidance).toMatchObject({
      pluginId, maturity: 'untested', skillName: pluginId,
      guidance: notice + '\n\n# Start here\n\nDraft a project brief.\n\nOperator note: Use a short brief.',
      files: ['references/brief.md'],
      availableSkills: [{ name: 'citation-format', description: 'Use short citations' }],
    });
    await expect(reg.handler(call({ file: 'references/brief.md' }))).resolves.toMatchObject({
      guidance: notice + '\n\nUse three sections.\n\nOperator note: Use a short brief.',
    });
    expect(f.readInstalledSkillFile.mock.calls).toEqual([
      [{ packageRoot: f.installed.packageRoot, skillPath: f.primary }, {}],
      [{ packageRoot: f.installed.packageRoot, skillPath: f.primary }, { file: 'references/brief.md' }],
    ]);
    f.disable();
    expect(await authorize()).toBe('deny');
    expect(f.isInstalledDigestPresent.mock.calls).toEqual([[{ packagesDir: f.packagesDir, archiveDigest: f.installed.archiveDigest }]]);
    f.uninstall();
    expect(await authorize()).toBe('deny');
    expect(f.isInstalledDigestPresent.mock.calls).toHaveLength(2);
  } finally { await f.close(); }
});

test('retracts all ambiguous revisions without losing unrelated valid sources', async () => {
  const f = await fixture();
  try {
    const competing = { ...f.installed, archiveDigest: 'd'.repeat(64) };
    const unrelated = { ...f.installed, pluginId: 'copy', archiveDigest: 'e'.repeat(64),
      skills: f.installed.skills.filter(skill => skill.name === 'citation-format') };
    f.setIndexed([f.installed, competing, f.installed, unrelated]);
    const [only, ...rest] = await loadInstalledAgentPluginToolSources({ workspaceId, ports: f.ports });
    expect(rest).toEqual([]);
    expect(only).toMatchObject({ id: 'agent_plugin_copy', pluginId: 'copy', defaultSkillName: 'citation-format',
      defaultSkillReason: "no eponymous skill folder ('skills/copy/SKILL.md') exists in this installed package — defaulting to its alphabetically-first skill" });
    expect(f.warn.mock.calls.map(([data]) => data)).toEqual([{ message: 'Plugin tool source skipped.' }]);
  } finally { await f.close(); }
});

test('unknown skills/files return safe recovery and a wrong argument fails instead of reading the default', async () => {
  const registrations = buildAgentPluginToolRegistrations({
    sources: [{ id: toolId, pluginId, archiveDigest: 'pinned', description: 'Read guidance', defaultSkillName: 'draft',
      skills: [{ name: 'draft', summary: 'Draft a brief', markdown: 'Write an outline first.' }] }],
    withExtensionApprovalPolicy: ({ registration }) => registration,
    gate: { isCallable: async ({ archiveDigest }) => archiveDigest === 'pinned' },
    ports: { permissions: { use: 'read', enable: 'enable' } },
  });
  const reg = registrations.find(registration => registration.descriptor.id === toolId)!;
  await expect(reg.handler(call({ skill: '/private/chosen/path', file: 'unknown.md' }))).resolves.toEqual({
    pluginId, skillName: 'draft', guidance: 'Write an outline first.', files: [], availableSkills: [],
    note: "Unrecognized skill for the 'studio-docs' plugin — showing the default skill 'draft' instead. Valid values: draft. File request refused: no supporting-file reader is available. Valid supporting files: (none).",
  });
  await expect(reg.handler(call({ source: 'anything' }))).rejects.toThrow("this tool accepts only optional 'skill' and 'file' arguments — unexpected field(s): source");
});

test('a host-owned supporting file is routed to the overlay and preserves the maturity and note order', async () => {
  const f = await fixture();
  try {
    const registered = new Map<string, ToolRegistration>();
    const hostFile = 'host/brief.md';
    const deliver = vi.fn<HostGuidancePort['deliver']>(async ({ result, file }, options) => {
      if (result.pluginId !== pluginId || file !== hostFile || options?.notice !== notice) throw new Error('wrong overlay route or maturity');
      return { guidance: notice + '\n\nHost rules for writing a brief.', files: ['references/brief.md', hostFile] };
    });
    await registerInstalledAgentPluginTools({
      ports: f.ports, workspaceId, withExtensionApprovalPolicy: ({ registration }) => registration,
      registry: { register: item => { registered.set(item.descriptor.id, item); } },
    }, { hostGuidance: { isFileRequest: ({ file }) => file.startsWith('host/'), deliver } });
    const tool = registered.get(toolId)!;
    const context = call({ skill: pluginId, file: hostFile });
    expect(await tool.policy.authorize({ ...context, tool: tool.descriptor })).toBe('allow');
    await expect(tool.handler(context)).resolves.toMatchObject({
      pluginId, skillName: pluginId, maturity: 'untested',
      guidance: notice + '\n\nHost rules for writing a brief.\n\nOperator note: Use a short brief.',
      files: ['references/brief.md', hostFile],
    });
    expect(f.readInstalledSkillFile.mock.calls).toEqual([[{ packageRoot: f.installed.packageRoot, skillPath: f.primary }, {}]]);
    expect(deliver.mock.calls[0]?.[0].file).toBe(hostFile);
    expect(f.appendNotes.mock.calls).toEqual([[{ workspaceId, pluginId, guidance: notice + '\n\nHost rules for writing a brief.' }]]);
  } finally { await f.close(); }
});

test('a subject a shipped manifest names after its tenth word is searchable', async () => {
  const { description } = JSON.parse(await readFile(new URL('../../../../slide-design/plugin.json', import.meta.url), 'utf8')) as { description: string };
  const [reg] = buildAgentPluginToolRegistrations({
    sources: [{ id: 'agent_plugin_slide_design', pluginId: 'slide-design', archiveDigest: 'digest', description: 'Read docs',
      searchSummary: description, defaultSkillName: 'draft', skills: [{ name: 'draft', summary: '', markdown: '' }] }],
    ports: { permissions: { use: 'read', enable: 'write' } },
    gate: { isCallable: async () => true }, withExtensionApprovalPolicy: ({ registration }) => registration,
  });
  const index = createToolSearchIndex({ rows: [reg!.descriptor] });
  expect(index.search({ query: 'accessibility' })).toHaveLength(1);
  expect(index.search({ query: 'access' })).toHaveLength(0);
});

test('the searchable excerpt of a long manifest summary ends on a whole word', () => {
  const [reg] = buildAgentPluginToolRegistrations({
    sources: [{ id: 'agent_plugin_long', pluginId: 'long', archiveDigest: 'digest', description: 'Read docs',
      searchSummary: `${'word '.repeat(31)}permissions and more`, defaultSkillName: 'draft',
      skills: [{ name: 'draft', summary: '', markdown: '' }] }],
    ports: { permissions: { use: 'read', enable: 'write' } },
    gate: { isCallable: async () => true }, withExtensionApprovalPolicy: ({ registration }) => registration,
  });
  expect(reg!.descriptor.usageNotes).toBe('word '.repeat(31).trim());
});

test.each([
  ['of exactly 160 characters is kept whole', `${'a'.repeat(155)} last`, `${'a'.repeat(155)} last`],
  ['of 161 characters loses the word that crosses the limit', `${'a'.repeat(155)} lasts`, 'a'.repeat(155)],
  ['of one 200-letter word is cut at 160', 'a'.repeat(200), 'a'.repeat(160)],
])('the searchable excerpt of a summary %s', (_case, searchSummary, excerpt) => {
  const [reg] = buildAgentPluginToolRegistrations({
    sources: [{ id: 'agent_plugin_limit', pluginId: 'limit', archiveDigest: 'digest', description: 'Read docs',
      searchSummary, defaultSkillName: 'draft', skills: [{ name: 'draft', summary: '', markdown: '' }] }],
    ports: { permissions: { use: 'read', enable: 'write' } },
    gate: { isCallable: async () => true }, withExtensionApprovalPolicy: ({ registration }) => registration,
  });
  expect(reg!.descriptor.usageNotes).toBe(excerpt);
});

test('a malformed public tool source fails with an actionable missing-default error', async () => {
  const [reg] = buildAgentPluginToolRegistrations({
    sources: [{ id: toolId, pluginId, archiveDigest: 'digest', description: 'Read docs', defaultSkillName: 'missing',
      skills: [{ name: 'draft', summary: 'Draft a brief', markdown: 'Start with an outline.' }] }],
    ports: { permissions: { use: 'read', enable: 'write' } },
    gate: { isCallable: async () => true }, withExtensionApprovalPolicy: ({ registration }) => registration,
  });
  await expect(reg!.handler(call({}))).rejects.toThrow(
    "agent-plugin tool 'agent_plugin_studio_docs': default skill 'missing' missing from its own skill list",
  );
});

test.each([
  { text: '', note: 'File request refused: missing.', guidance: 'Start with an outline.' },
  { text: 'Use three sections.', note: 'Supporting inventory incomplete.', guidance: 'Use three sections.' },
  { text: '', guidance: '' },
])('preserves readable content and uses instructions only for an empty refused read: %j', async scenario => {
  const readFile = vi.fn<NonNullable<AgentPluginSkillDetail['readFile']>>(async () => ({
    text: scenario.text, files: ['references/brief.md'], ...(scenario.note === undefined ? {} : { note: scenario.note }),
  }));
  const source: AgentPluginToolSource = { id: toolId, pluginId, archiveDigest: 'digest', description: 'Read docs', defaultSkillName: 'draft',
    skills: [{ name: 'draft', summary: 'Draft a brief', markdown: 'Start with an outline.', readFile }] };
  const [reg] = buildAgentPluginToolRegistrations({ sources: [source], ports: { permissions: { use: 'read', enable: 'write' } },
    gate: { isCallable: async () => true }, withExtensionApprovalPolicy: ({ registration }) => registration });
  await expect(reg!.handler(call({ file: 'references/brief.md' }))).resolves.toEqual({
    pluginId, skillName: 'draft', guidance: scenario.guidance, files: ['references/brief.md'], availableSkills: [],
    ...(scenario.note === undefined ? {} : { note: scenario.note }),
  });
  expect(readFile.mock.calls).toEqual([[{}, { file: 'references/brief.md' }]]);
});

test('host discovery metadata survives skill registration and a safe unknown name gets precise recovery', async () => {
  const metadata = { title: 'Studio guidance', search: { keywords: 'write a project brief', queries: ['How do I draft?'] } };
  const [reg] = buildAgentPluginToolRegistrations({
    sources: [{ id: toolId, pluginId, archiveDigest: 'digest', description: 'Read docs', defaultSkillName: 'draft',
      skills: [{ name: 'draft', summary: 'Draft a brief', markdown: 'Start with an outline.' }] }],
    ports: { permissions: { use: 'read', enable: 'write' }, metadata: { [toolId]: metadata } },
    gate: { isCallable: async () => true }, withExtensionApprovalPolicy: ({ registration }) => registration,
  });
  expect(reg!.descriptor.metadata).toEqual({ ...metadata, search: { ...metadata.search, keywords: 'Studio Docs read load guidance instructions skills help examples reference write a project brief draft', names: ['draft'] } });
  await expect(reg!.handler(call({ skill: 'missing' }))).resolves.toEqual({
    pluginId, skillName: 'draft', guidance: 'Start with an outline.', files: [], availableSkills: [],
    note: "Unrecognized skill 'missing' for the 'studio-docs' plugin — showing the default skill 'draft' instead. Valid values: draft.",
  });
});

test('an indeterminate activation denies before checking installation and logs through the default sink', async () => {
  const f = await fixture();
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  try {
    const { report: _report, ...ports } = f.ports;
    const gate = createAgentPluginToolGate({ workspaceId, ports: { ...ports, activations: { ...ports.activations,
      resolveAgentPluginActivation: async () => ({ verdict: 'undetermined', reason: 'unreadable' }),
    } } });
    await expect(gate.isCallable({ pluginId, archiveDigest: f.installed.archiveDigest })).resolves.toBe(false);
    expect(f.isInstalledDigestPresent.mock.calls).toEqual([]);
    expect(warn.mock.calls).toEqual([['[agent-plugins] Tool call denied: activation could not be established.']]);
  } finally { warn.mockRestore(); await f.close(); }
});

test('tool source failures use safe default diagnostics and a valid singleton needs no host navigation text', async () => {
  const f = await fixture();
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  try {
    const { report: _report, messages: _messages, ...ports } = f.ports;
    f.setIndexed([{ ...f.installed, skills: [{ name: 'missing', skillPath: 'skills/missing/SKILL.md' }] }]);
    await expect(loadInstalledAgentPluginToolSources({ workspaceId, ports })).resolves.toEqual([]);
    expect(warn.mock.calls).toEqual([['[agent-plugins] Plugin tool source skipped.', 'Error(ENOENT)']]);
    f.setIndexed([{ ...f.installed, skills: f.installed.skills.filter(skill => skill.name === pluginId) }]);
    const sources = await loadInstalledAgentPluginToolSources({ workspaceId, ports });
    expect(sources.map(source => source.pluginId)).toEqual([pluginId]);
    expect(sources[0]!.description).toContain("Defaults to 'studio-docs'.");
    expect(sources[0]!.description).not.toContain('Workspace panel');
    expect(sources[0]!.description).not.toContain('undefined');
    expect(sources[0]!.searchKeywords).toEqual(['studio/docs', 'writers', 'cap:document']);
  } finally { warn.mockRestore(); await f.close(); }
});

test('the overlay receives ordinary plugin reads without a host file or an undeclared maturity notice', async () => {
  const f = await fixture();
  try {
    await writeFile(path.join(f.installed.packageRoot, 'plugin.json'), JSON.stringify({ name: pluginId, extensions: { jini: { id: 'studio/docs' } } }));
    const registered = new Map<string, ToolRegistration>();
    const deliver = vi.fn<HostGuidancePort['deliver']>(async () => ({ guidance: 'Host overview.', files: ['host/brief.md'] }));
    await registerInstalledAgentPluginTools({ ports: f.ports, workspaceId, withExtensionApprovalPolicy: ({ registration }) => registration,
      registry: { register: item => { registered.set(item.descriptor.id, item); } },
    }, { hostGuidance: { isFileRequest: () => false, deliver } });
    await expect(registered.get(toolId)!.handler(call({ file: 'references/brief.md' }))).resolves.toMatchObject({
      pluginId, guidance: 'Host overview.\n\nOperator note: Use a short brief.', files: ['host/brief.md'],
    });
    expect(deliver.mock.calls).toEqual([[{ result: {
      pluginId, skillName: pluginId, guidance: 'Use three sections.', files: ['references/brief.md'],
      availableSkills: [{ name: 'citation-format', description: 'Use short citations' }],
    } }, {}]]);
    expect(f.readInstalledSkillFile.mock.calls).toEqual([[{ packageRoot: f.installed.packageRoot, skillPath: f.primary }, { file: 'references/brief.md' }]]);
  } finally { await f.close(); }
});

test('the "Use when" line comes from the plugin, on one limited line', async () => {
  const f = await fixture();
  try {
    const useWhen = async (description?: string) => {
      const { description: _ignored, ...plugin } = f.installed;
      f.setIndexed([description === undefined ? plugin : { ...plugin, description }]);
      const [source] = await loadInstalledAgentPluginToolSources({ workspaceId, ports: f.ports });
      return source!.description.split('\n').find(line => line.startsWith('Use when: '))!;
    };
    expect(await useWhen('Draft release notes.')).toBe('Use when: Draft release notes.');
    expect(await useWhen('Audit\nbillable hours.')).toBe('Use when: Audit billable hours.');
    expect((await useWhen('word '.repeat(100))).length).toBeLessThanOrEqual('Use when: '.length + 160);
    expect(await useWhen()).toMatch(/^Use when: (?!Planning\.).+/);
  } finally { await f.close(); }
});

test('lists the skills of installed plugins with their plugin and summary', async () => {
  const f = await fixture();
  try {
    await expect(listInstalledAgentPluginSkills({ workspaceId, ports: f.ports })).resolves.toEqual([
      { id: 'studio-docs/citation-format', name: 'citation-format', description: 'Use short citations', pluginId },
      { id: 'studio-docs/studio-docs', name: pluginId, description: 'Draft a project brief.', pluginId },
    ]);
  } finally { await f.close(); }
});

test('a scope off record denies the call for that scope only, resolved from each call', async () => {
  const f = await fixture();
  try {
    const gate = createAgentPluginToolGate({ workspaceId, ports: f.ports }, { scopeFor: ({ run }) => run.id });
    const identity = { pluginId, archiveDigest: f.installed.archiveDigest };
    const principal = { id: 'owner' };
    const off = createAgentPluginLifecycle({ ...nativePorts, layout: createAgentPluginLayout({ root: f.workspaceRoot }) });
    await off.setScopeAgentPluginEnabled({ workspaceRoot: f.workspaceRoot, pluginScope: 'app-a', pluginId, enabled: false, actor: 'owner' });

    await expect(gate.isCallable(identity, { run: { id: 'app-a' }, principal })).resolves.toBe(false);
    await expect(gate.isCallable(identity, { run: { id: 'app-b' }, principal })).resolves.toBe(true);
    await expect(gate.isCallable(identity, { run: { id: 'app-b' }, principal, pluginScope: 'app-a' })).resolves.toBe(false);

    const registered: ToolRegistration[] = [];
    await registerInstalledAgentPluginTools({ workspaceId, ports: f.ports, registry: { register: registration => registered.push(registration) },
      withExtensionApprovalPolicy: ({ registration }) => registration }, { scopeFor: ({ run }) => run.id });
    const authorize = (runId: string) => Promise.all(registered.map(({ descriptor, policy }) =>
      policy.authorize({ run: { id: runId }, principal, tool: descriptor, input: {} })));
    expect(new Set(await authorize('app-a'))).toEqual(new Set(['deny']));
    expect(new Set(await authorize('app-b'))).toEqual(new Set(['allow']));
  } finally { await f.close(); }
});

test('a scope that cannot be established denies, and no scope keeps the workspace answer', async () => {
  const f = await fixture();
  try {
    const identity = { pluginId, archiveDigest: f.installed.archiveDigest };
    const context = { run: { id: 'run' }, principal: { id: 'owner' } };
    const throwing = createAgentPluginToolGate({ workspaceId, ports: f.ports }, { scopeFor: () => { throw new Error('no app'); } });
    await expect(throwing.isCallable(identity, context)).resolves.toBe(false);
    const resolving = createAgentPluginToolGate({ workspaceId, ports: f.ports }, { scopeFor: () => undefined });
    await expect(resolving.isCallable(identity)).resolves.toBe(false);
    await expect(resolving.isCallable(identity, context)).resolves.toBe(true);
    const { readScopeDisabledPlugins: _unused, ...withoutScopeRead } = f.ports.activations;
    const unsupported = createAgentPluginToolGate({ workspaceId, ports: { ...f.ports, activations: withoutScopeRead } });
    await expect(unsupported.isCallable(identity, { pluginScope: 'app-a' })).resolves.toBe(false);
    await expect(unsupported.isCallable(identity)).resolves.toBe(true);
    expect(f.warn).toHaveBeenCalledTimes(3);
  } finally { await f.close(); }
});
