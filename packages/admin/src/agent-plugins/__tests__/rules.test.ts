import { describe, expect, it } from 'vitest';
import { agentPluginGlyphKind, humanizeAgentPluginId, agentPluginDisableCopy, agentPluginFileNotice } from '../rules.js';
import { buildPackageFileTree, visiblePackageFileRows, firstPackageFilePath, ancestorFolderPaths, packageFileTreeKeyAction, packageFileIconKind } from '../package-file-tree.js';
import type { AgentPluginSummary } from '../models.js';
const summary: AgentPluginSummary = { pluginId: 'ui-ux-design', version: null, description: null, enabled: false, keywords: [], skills: [{ name: 'frontend-accessibility', summary: 'Accessible UI' }], mcpServerIds: [] };
it('keeps acronyms and classifies whole words with id before weaker skill evidence', () => { expect(humanizeAgentPluginId({ pluginId: 'ui-ux-design' })).toBe('UI UX Design'); expect(humanizeAgentPluginId({ pluginId: '--mcp-api--' })).toBe('MCP API'); expect(agentPluginGlyphKind({ plugin: summary })).toBe('design'); expect(agentPluginGlyphKind({ plugin: { ...summary, pluginId: 'guide', skills: [] } })).toBe('package'); expect(agentPluginGlyphKind({ plugin: { ...summary, pluginId: 'unknown', keywords: ['Deploy'], skills: [] } })).toBe('deploy'); });
it('names the target and reversible workspace effect without claiming hidden rows or deletion', () => { const copy = agentPluginDisableCopy({ pluginId: 'ui-ux-design', variant: 'remove' }); expect(copy.title).toBe('Turn off UI UX Design?'); expect(copy.confirmLabel).toBe('Turn off'); expect(copy.body).toContain('remains listed on both tabs'); expect(agentPluginDisableCopy({ pluginId: 'api', variant: 'disable' }).title).toBe('Disable API for this workspace?'); });
it('retains omissions and fails safe for unknown/null-content omissions', () => { const file = { relativePath: 'a', sizeBytes: 1, content: null, omitted: null }; expect(agentPluginFileNotice({ file })).toBe('This file could not be read.'); expect(agentPluginFileNotice({ file: { ...file, omitted: 'symlink' } })).toBe('Symbolic link — not followed.'); expect(agentPluginFileNotice({ file: { ...file, content: 'hello' } })).toBeNull(); expect(agentPluginFileNotice({ file: { ...file, omitted: 'future' as never } })).toBe('This file could not be read.'); });
it('sorts files first, naturally, deduplicates paths and selects the display top file', () => { const tree = buildPackageFileTree({ paths: ['skills/z/SKILL.md', 'file10.md', 'file2.md', 'plugin.json', 'skills/z/SKILL.md', '', '/skills//z/SKILL.md'] }); expect(tree.map(n => n.name)).toEqual(['file2.md', 'file10.md', 'plugin.json', 'skills']); expect(firstPackageFilePath({ nodes: tree })).toBe('file2.md'); expect(ancestorFolderPaths({ filePath: 'skills/z/SKILL.md' })).toEqual(['skills', 'skills/z']); expect(visiblePackageFileRows({ nodes: tree, isExpanded: () => true }).map(r => r.node.path)).toEqual(['file2.md', 'file10.md', 'plugin.json', 'skills', 'skills/z', 'skills/z/SKILL.md']); });
it('implements folder keyboard expansion, parent focus, jumps and file opening', () => { const tree = buildPackageFileTree({ paths: ['skills/z/SKILL.md', 'plugin.json'] }), expanded = new Set<string>(); const isExpanded = ({ path }: { path: string }) => expanded.has(path); const rows = () => visiblePackageFileRows({ nodes: tree, isExpanded }); const key = (currentPath: string, key: string) => packageFileTreeKeyAction({ rows: rows(), currentPath, key, isExpanded }); expect(key('plugin.json', 'ArrowDown')).toEqual({ focus: 'skills' }); expect(key('skills', 'ArrowRight')).toEqual({ focus: 'skills', setExpanded: { path: 'skills', expanded: true } }); expanded.add('skills'); expect(key('skills', 'ArrowRight')).toEqual({ focus: 'skills/z' }); expect(key('skills/z', 'ArrowLeft')).toEqual({ focus: 'skills' }); expanded.add('skills/z'); expect(key('skills/z', 'ArrowLeft')).toEqual({ focus: 'skills/z', setExpanded: { path: 'skills/z', expanded: false } }); expect(key('skills/z/SKILL.md', 'Enter')).toEqual({ focus: 'skills/z/SKILL.md', open: 'skills/z/SKILL.md' }); expect(key('skills', ' ')).toEqual({ focus: 'skills', setExpanded: { path: 'skills', expanded: false } }); expect(key('skills', 'Home')).toEqual({ focus: 'plugin.json' }); expect(key('plugin.json', 'End')).toEqual({ focus: 'skills/z/SKILL.md' }); expect(key('skills', 'a')).toEqual({}); expect(packageFileIconKind({ fileName: '.env' })).toBe('config'); expect(packageFileIconKind({ fileName: 'SKILL.MD' })).toBe('markdown'); });

describe("humanizeAgentPluginId", () => {
  it("title-cases word segments", () => {
    expect(humanizeAgentPluginId({ pluginId: "site-compliance" })).toBe("Site Compliance");
  });

  it("uppercases acronym segments instead of title-casing them", () => {
    // Rendered as "Ui Ux Design" before this, on the one screen whose job is recognizing a package
    // at a glance.
    expect(humanizeAgentPluginId({ pluginId: "ui-ux-design" })).toBe("UI UX Design");
    expect(humanizeAgentPluginId({ pluginId: "mcp-bridge" })).toBe("MCP Bridge");
    expect(humanizeAgentPluginId({ pluginId: "seo-api-tools" })).toBe("SEO API Tools");
  });

  it("does not uppercase a word that merely starts with an acronym's letters", () => {
    expect(humanizeAgentPluginId({ pluginId: "uid-generator" })).toBe("Uid Generator");
    expect(humanizeAgentPluginId({ pluginId: "apiary-sync" })).toBe("Apiary Sync");
  });

  it("names no plugin by hand: every id takes the generic transform", () => {
    expect(humanizeAgentPluginId({ pluginId: "acme-deploy-example" })).toBe("Acme Deploy Example");
  });
});
