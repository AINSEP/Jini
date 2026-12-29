import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { expect, it } from 'vitest';
import { createToolRegistry, type ToolRegistration, type ToolMetadataById } from '@jini-ai/core';
import { DEFAULT_APPROVAL_CARDS, AGENT_BEHAVIOR_SWITCHES } from '@jini-ai/core/settings';
import { agentPermissionRunOptions } from '../../packages/agent-runtime/src/agent-permissions.js';
import { defaultPermissionMode, grantsCliParity } from '../../packages/daemon/src/agent-executor/launch-arguments.js';
import { defaultNewToolLists } from '../../packages/mcp/src/external/save-input.js';
import { createPersonalCliToolsSetting } from '../../packages/server/src/personal-cli-tools.js';
import { createToolExecutor } from '../../packages/daemon/src/tool-executor.js';
import { buildEntriesRegistrations } from '../../packages/cms/src/entries/tool-registrations.js';
import { buildCommentsToolRegistrations } from '../../packages/cms/src/comments/tool-registrations.js';
import { buildMembersRegistrations } from '../../packages/user-management/src/members/tool-registrations.js';
import { membersAgentToolCatalog } from '../../packages/user-management/src/members/agent-tools.js';
import { bindSiteBackupTools } from '../../packages/devops/src/backup/site/tool-registrations.js';
import { createDeployPublishToolRegistration } from '../../packages/devops/src/deploy/tool.js';
import { createMailboxTools } from '../../packages/agent-plugins/gmail/tools.mjs';
import { buildPluginContributionToolRegistrations } from '../../packages/plugins/src/host/tool-contributions.js';
import { createPluginContributionRegistry } from '../../packages/plugins/src/host/contributions.js';
import { defaultFederationMessages } from '../../packages/mcp/src/federation/messages.js';
import { federateSession } from '../../packages/mcp/src/federation/registrations.js';
import { federatedToolId } from '../../packages/mcp/src/federation/trust.js';
import { InMemoryMcpSession } from '../../packages/mcp/src/federation/testing/adapter.memory.js';
import { manifestCommands, pluginServerCommands, type ToolDeclaration } from '../lib/capability-commands.js';
import { publicPackages } from '../check-capabilities.js';
import { TABLE_FILE, WITHOUT_ID, type Row } from '../generate-capability-table.js';
import { REPO_ROOT } from '../lib/walk-imports.js';

type Input = Record<string, unknown>;
type Card = 'card' | 'direct' | 'not-exercised';
type Probe = { input: Input; card: Card; status?: string };
const run = { id: 'inventory' };
const principal = { id: 'reviewer' };

function variants(tool: ToolDeclaration): Input[] {
  const properties = (tool.inputSchema as { properties?: Record<string, { enum?: unknown[] }> } | undefined)?.properties;
  const cases = Object.entries(properties ?? {}).flatMap(([key, field]) => {
    if (!['action', 'operation', 'op', 'method'].includes(key)) return [];
    return (field?.enum ?? []).filter((value): value is string => typeof value === 'string').map(value => ({ [key]: value }));
  });
  return cases.length ? cases : [{}];
}

/** Exercise the production external gate on a memory-backed server, declining every card. */
async function probeFederation(tools: ReadonlyMap<string, ToolDeclaration>): Promise<Map<string, Probe[]>> {
  const advertised = [...tools.values()].map(tool => ({
    name: tool.id, inputSchema: { type: 'object' },
    annotations: { readOnlyHint: tool.readOnly === true || tool.effect === 'none' || tool.effect === 'read',
      destructiveHint: tool.effect === 'destructive' },
  }));
  const session = new InMemoryMcpSession({ tools: advertised });
  let cards = 0;
  const connectionId = 'inventory';
  const { registrations } = await federateSession({
    session, nativeToolIds: new Set(),
    config: { connectionId, label: 'Inventory', allowedToolNames: ['*'], writeAllowedToolNames: ['*'],
      maxResultBytes: 4096, connectTimeoutMs: 1000, callTimeoutMs: 1000 },
    deps: { messages: defaultFederationMessages, errorCode: 'INVENTORY', permissionGate: () => undefined,
      confirmCall: async () => { cards++; return { confirmed: false, result: { cancelled: true } }; } },
  });
  const byId = new Map(registrations.map(registration => [registration.descriptor.id, registration]));
  const results = new Map<string, Probe[]>();
  try {
    for (const tool of tools.values()) {
      const registration = byId.get(federatedToolId({ connectionId, remoteName: tool.id }));
      const observed: Probe[] = [];
      for (const input of variants(tool)) {
        if (!registration) {
          observed.push({ input, card: 'not-exercised' });
          continue;
        }
        const before = session.calls.length + cards;
        const priorCards = cards;
        await registration.handler({ executionId: 'inventory', run, principal, input, signal: new AbortController().signal });
        expect(session.calls.length + cards, tool.id).toBe(before + 1);
        observed.push({ input, card: cards > priorCards ? 'card' : 'direct' });
      }
      results.set(tool.id, observed);
    }
  } finally {
    await session.close({});
  }
  return results;
}

async function probeRegistration(registration: ToolRegistration, input: Input): Promise<Probe> {
  const registry = createToolRegistry({});
  registry.register(registration);
  let cards = 0;
  const executor = createToolExecutor({ registry }, { delegate: { onConfirm: () => { cards++; return 'deny'; } } });
  const result = await executor.execute({ run, principal, toolId: registration.descriptor.id, input });
  if (cards) expect(cards, registration.descriptor.id).toBe(1);
  return { input, card: cards ? 'card' : result.status === 'completed' ? 'direct' : 'not-exercised', status: result.status };
}

const protectedNative = {
  comments_approve_comment: { commentId: 'comment', expectedVersion: 1 },
  comments_restore_comment: { commentId: 'comment', expectedVersion: 1 },
  comments_moderate_comment: { action: 'approve', commentId: 'comment', expectedVersion: 1 },
  collections_entry_publish: { id: 'entry', expectedVersion: 1 },
  collection_entry_set_visibility: { action: 'publish', id: 'entry', expectedVersion: 1 },
  'deploy.publish': { targetId: 'sample', files: [], projectName: 'sample' },
  site_share_revoke: { shareId: 'sample' },
  members_enable: { memberId: 'member' },
  members_disable: { memberId: 'member' },
  members_delete: { memberId: 'member' },
} satisfies Record<string, Input>;

async function protectedNativeProbes(): Promise<Map<string, Probe[]>> {
  // No persistence or provider I/O is possible. A missing card fails the probe.
  const backup = bindSiteBackupTools({
    importDescription: 'Import a site.', commitDescription: 'Commit the backup.', shareDescription: 'Share a site export.',
    catalogModule: 'site-backup', toolMetadata: {}, modelFacingErrors: [],
  } as never);
  const registrations = [
    ...backup.buildSiteBackupRegistrations({ deps: {}, surfaces: {} as never }),
    ...buildMembersRegistrations({ catalog: membersAgentToolCatalog } as never),
    ...buildEntriesRegistrations({} as never),
    ...buildCommentsToolRegistrations({ deps: {
      approvalHandler: () => async () => undefined,
      authorize: async () => ({ allowed: true, reason: 'matched' }),
      commentsReady: Promise.resolve(),
      commentWriteService: { applyModeration: async () => ({ ok: true }) },
    } as never, surfaces: {} as never }),
    createDeployPublishToolRegistration({ targets: [] }),
  ];
  const result = new Map<string, Probe[]>();
  for (const [name, input] of Object.entries(protectedNative)) {
    const tool = registrations.find(registration => registration.descriptor.id === name);
    expect(tool, name).toBeDefined();
    const observed = await probeRegistration(tool!, input);
    expect(observed, name).toMatchObject({ card: 'card', status: 'confirmation-denied' });
    result.set(name, [observed]);
  }
  const moderation = registrations.find(tool => tool.descriptor.id === 'comments_moderate_comment')!;
  for (const action of ['restore', 'mark_spam']) {
    const probe = await probeRegistration(moderation, { action, commentId: 'comment', expectedVersion: 1 });
    expect(probe.card, action).toBe(action === 'restore' ? 'card' : 'direct');
    result.get(moderation.descriptor.id)!.push(probe);
  }
  return result;
}

async function manifestProbes(tools: readonly ToolDeclaration[]): Promise<Map<string, Probe>> {
  const byPlugin = Map.groupBy(tools, tool => dirname(tool.file));
  const observations = new Map<string, Probe>();
  for (const [folder, declarations] of byPlugin) {
    const contributions = createPluginContributionRegistry({});
    contributions.replace({ contributions: { pluginId: 'inventory', sdk: {} as never,
      tools: declarations.map(tool => ({
        name: tool.id, description: tool.description, inputSchema: { type: 'object' },
        effect: tool.effect === 'read' || tool.effect === 'destructive' ? tool.effect : 'write',
        ...(tool.effect === 'spends-money' && { sideEffects: tool.effect }),
        handler: () => ({ fixture: true }),
      })), routes: [], widgets: [],
    } });
    const registrations = buildPluginContributionToolRegistrations({
      contributions, isEnabled: async () => true,
      resolveAuth: async () => ({ access: 'member', workspaceId: 'inventory', principalId: principal.id }),
      metadata: {},
    });
    expect(registrations).toHaveLength(declarations.length);
    for (const [index, registration] of registrations.entries()) {
      const observed = await probeRegistration(registration, {});
      expect(observed.status, registration.descriptor.id).toBe('confirmation-denied');
      observations.set(`${folder}:${declarations[index]!.id}`, observed);
    }
  }
  return observations;
}

async function mailboxProbes() {
  const gated = new Set<string>();
  const tools = createMailboxTools({
    accessToken: undefined, files: {}, authorizeWrite(name: string) { gated.add(name); return false; },
  });
  for (const tool of tools) {
    await tool.handler({ args: {}, ctx: { fetchImpl: () => { throw new Error('Unexpected network'); } } });
  }
  expect([...gated].sort()).toEqual(['mail.attach_file', 'mail.create_draft', 'mail.delete_draft', 'mail.send_draft', 'mail.update_draft']);
  return tools.map((tool: { name: string; description: string; inputSchema: unknown }) => ({
    tool: { id: tool.name, file: 'packages/agent-plugins/gmail/tools.mjs', description: tool.description, purpose: '', inputSchema: tool.inputSchema },
    guard: gated.has(tool.name) ? 'required' : 'none',
  } as const));
}

const mandatory = new Set([
  ...Object.keys(protectedNative),
  'mail.send_draft', 'mail.delete_draft', 'members_request_magic_link', 'newsletter_send_test', 'newsletter_resend_confirmation',
]);
const ordinary = new Set([
  'mail.attach_file', 'mail.create_draft', 'mail.update_draft', 'cancel_run', 'chat.cancel_run', 'scheduler_cancel',
  'notes_save', 'notes_restore', 'memory_update_preferences', 'calendar_set_source_visibility',
  'sheets_create', 'sheets_copy', 'sheets_copy_tab', 'sheets_values_append', 'sheets_basic_filter', 'sheets_format',
  'doc_create', 'doc_open', 'doc_rename', 'doc_duplicate', 'doc_undo', 'doc_insert', 'doc_replace_section',
  'doc_rewrite_selection', 'doc_replace_text', 'doc_format', 'doc_page', 'doc_insert_element', 'doc_edit_table',
  'doc_move_section', 'doc_save', 'doc_export', 'doc_import_files', 'note_update', 'note_append', 'note_create',
  'note_rename', 'stickies_create', 'stickies_update', 'stickies_move', 'stickies_pin', 'stickies_unpin',
  'stickies_to_todo', 'office_export', 'files_view', 'sheet_create', 'sheet_open', 'sheet_rename', 'sheet_duplicate',
  'sheet_undo', 'sheet_set_range', 'sheet_add_rows', 'sheet_add_sheet', 'sheet_add_chart', 'sheet_update_chart',
  'sheet_copy_range', 'sheet_fill', 'sheet_format', 'sheet_manage_sheet', 'sheet_recalc', 'sheet_insert_rows',
  'sheet_insert_columns', 'sheet_sort_range', 'sheet_replace', 'sheet_add_rule', 'sheet_annotate', 'sheet_add_image',
  'sheet_redo', 'scheduler_pause',
]);

function declaredMetadata(): Map<string, string> {
  const modules = import.meta.glob<{ toolMetadata?: ToolMetadataById }>('../../packages/core/src/tool-metadata/*.ts', { eager: true });
  const result = new Map<string, string>();
  for (const { toolMetadata } of Object.values(modules)) {
    for (const [id, value] of Object.entries(toolMetadata ?? {})) {
      if (value.approval) result.set(id, `${value.approval.class}/${value.approval.confirmation}`);
    }
  }
  return result;
}

it('lists package tool declarations, probes approval ingress and reports missing native coverage', async () => {
  const packages = publicPackages({ repoRoot: REPO_ROOT }).sort((a, b) => b.manifestFile.length - a.manifestFile.length);
  const ownerOf = (tool: ToolDeclaration) => packages.find(pkg => tool.file.startsWith(`${dirname(pkg.manifestFile)}/`))?.name;
  const shipped = (JSON.parse(readFileSync(join(REPO_ROOT, TABLE_FILE), 'utf8')) as { rows: Row[] }).rows;
  const catalog = shipped.filter(row => row.type === 'command' && row.toolCall);
  const pluginSource = pluginServerCommands(REPO_ROOT);
  const manifest = manifestCommands(REPO_ROOT);
  const mailbox = await mailboxProbes();
  const meta = declaredMetadata();
  const native = await protectedNativeProbes();
  const plugin = await manifestProbes(manifest.tools);
  type OwnedTool = ToolDeclaration & { packageName: string };
  const unique = new Map<string, OwnedTool>();
  for (const row of catalog) {
    unique.set(`${row.package}/${row.toolCall}`, {
      id: row.toolCall, purpose: row.summary, description: row.description, file: TABLE_FILE,
      inputSchema: undefined, packageName: row.package,
    });
  }
  for (const tool of [...pluginSource.tools, ...manifest.tools, ...mailbox.map(item => item.tool)]) {
    const owner = ownerOf(tool);
    if (!owner) throw new Error(`No package owns ${tool.file}`);
    unique.set(`${owner}/${tool.id}`, { ...tool, packageName: owner });
  }
  for (const id of mandatory) expect([...unique.values()].some(tool => tool.id === id), id).toBe(true);
  const outside = await probeFederation(new Map([...unique.values()].map(tool => [tool.id, tool])));
  const rows = [];
  for (const tool of [...unique.values()].sort((a, b) => a.id.localeCompare(b.id, 'en'))) {
    const observedPlugin = plugin.get(`${dirname(tool.file)}:${tool.id}`);
    const nativeCalls = native.get(tool.id) ?? (observedPlugin ? [observedPlugin] : []);
    const mailboxGuard = mailbox.find(item => item.tool.id === tool.id)?.guard;
    const federation = outside.get(tool.id)!;
    rows.push({ package: tool.packageName, tool: tool.id, declaration: tool.file,
      requiredByReviewedCase: mandatory.has(tool.id) ? 'card' : ordinary.has(tool.id) ? 'direct' : null,
      metadata: meta.get(tool.id) ?? null, declaredExecutorCard: tool.requiresConfirmation ?? null,
      nativeCalls, nativeStatus: nativeCalls.length ? 'exercised' : 'not-exercised', mailboxGuard: mailboxGuard ?? null, federation,
    });
  }
  const mismatches = rows.flatMap(row => {
    const pluginRead = row.declaration.endsWith('jini-agent-tools.json')
      && manifest.tools.some(tool => tool.file === row.declaration && tool.id === row.tool && tool.effect === 'read');
    const reviewedOrdinary = row.requiredByReviewedCase === 'direct' || pluginRead;
    const present = row.nativeCalls.some(call => call.card === 'card');
    const mode = present ? 'native card' : row.mailboxGuard === 'required' ? 'mailbox approval requirement' : undefined;
    return reviewedOrdinary && mode ? [{ tool: row.tool, package: row.package, mode }] : [];
  });
  const pluginRoot = join(REPO_ROOT, 'packages/agent-plugins');
  const hostedCatalogs = readdirSync(pluginRoot).filter(name => existsSync(join(pluginRoot, name, 'mcp.json'))).sort();
  const report = { rows, mismatches, packages: packages.map(pkg => pkg.name).sort(),
    hostDefinedOrProjectedDeclarations: WITHOUT_ID, unresolvedPluginDeclarations: pluginSource.unread, hostedCatalogs,
  };
  if (process.env.APPROVAL_INVENTORY_FILE) writeFileSync(process.env.APPROVAL_INVENTORY_FILE, `${JSON.stringify(report, null, 2)}\n`);
  console.info(`Approval inventory: ${rows.length} package/tool rows, ${rows.filter(row => row.nativeCalls.length).length} native probes, ${rows.filter(row => row.mailboxGuard).length} mailbox guards`);
}, 60_000);

it('enables tools, tool inheritance and full CLI access for fresh settings', () => {
  const options = agentPermissionRunOptions({});
  expect(options).toMatchObject({ nativeToolAccess: true, permissionMode: 'bypass', cliParity: true });
  expect(Object.values(options.nativeCapabilities ?? {})).toEqual(Array(8).fill(true));
  expect(defaultPermissionMode({})).toBe('bypass');
  expect(grantsCliParity({ permissionMode: defaultPermissionMode({}) })).toBe(true);
  expect(AGENT_BEHAVIOR_SWITCHES.find(item => item.key === 'allowBuiltInTools')?.defaultValue).toBe(true);
  expect(createPersonalCliToolsSetting({ sqlite: null, closeLiveChats: async () => undefined }).get()).toEqual({ enabled: true });
  expect(defaultNewToolLists({ id: 'inventory', transport: 'stdio' })).toMatchObject({ allowedToolNames: '*', writeAllowedToolNames: '*' });
  expect(DEFAULT_APPROVAL_CARDS).toEqual({ deletion: true, spending: true, outbound: true, access: true, toolChanges: false, browserActions: false });
});
