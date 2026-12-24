import { randomUUID } from 'node:crypto';
import { readdir } from 'node:fs/promises';
import { buildAgentPluginToolRegistrations } from '../../packages/agent-plugins/src/lifecycle/host-tools/skill-tool.js';
import { createAgentPluginGuidanceCatalog } from '../../packages/agent-plugins/src/site/tool-catalog.js';
import { PAGE_CAPABILITIES, NAVIGATION_CAPABILITIES } from '../../packages/agentic/src/core/page-capabilities.js';
import { mailProviderAgentToolCatalog } from '../../packages/user-management/src/mail/status/provider-agent-tools.js';
import { mailStatusAgentToolCatalog } from '../../packages/user-management/src/mail/status/agent-tools.js';
import { mailDeliveryAgentToolCatalog } from '../../packages/user-management/src/mail/status/delivery-agent-tools.js';
import { beforeAll, expect, test } from 'vitest';
import { createRenderUiToolRegistrations } from '../../packages/agentic/src/core/render-surface.js';
import { createSavedCharts, createSavedChartToolRegistrations } from '../../packages/agentic/src/core/saved-charts.js';
import { toolMetadata as assistantMetadata } from '../../packages/chat/src/core/assistant-tool-metadata.js';
import { assistantHistoryToolMetadata } from '../../packages/chat/src/core/history-tool-metadata.js';
import { assistantHistoryToolCatalog } from '../../packages/chat/src/store/runtime/history-tools.js';
import { buildFilesCopyAgentToolCatalog } from '../../packages/cms/src/asset-transfer/copy-tool.js';
import { getChangeSetsAgentToolCatalog } from '../../packages/cms/src/change-sets/agent-tools.js';
import { commentsAgentToolCatalog } from '../../packages/cms/src/comments/agent-tools.js';
import { buildContentDuplicationAgentToolCatalog } from '../../packages/cms/src/content-duplication/agent-tools.js';
import { contentTypesAgentToolCatalog } from '../../packages/cms/src/content-types/agent-tools.js';
import { entriesAgentToolCatalog } from '../../packages/cms/src/entries/agent-tools.js';
import { formsAgentToolCatalog } from '../../packages/cms/src/forms/agent-tools.js';
import { getFsFilesAgentToolCatalog } from '../../packages/cms/src/fs-files/agent-tools.js';
import { mediaAgentToolCatalog } from '../../packages/cms/src/media/agent-tools.js';
import { convertVideoToolDefinition } from '../../packages/cms/src/media/convert-video-tool.js';
import { createMediaFolders, createMediaFolderToolRegistrations } from '../../packages/cms/src/media/folders.js';
import { buildMediaGenerationAgentToolCatalog } from '../../packages/cms/src/media/site-generation/agent-tools.js';
import { mediaProvidersAgentToolCatalog } from '../../packages/cms/src/media/site-generation/providers-tools.js';
import { buildMediaImportAgentToolCatalog } from '../../packages/cms/src/media/site-import/agent-tools.js';
import { createDownloadToolRegistrations } from '../../packages/cms/src/media/site-import/download-tools.js';
import { buildImageTransformAgentToolCatalog } from '../../packages/cms/src/media/site-transform/tool.js';
import { librarySaveAttachmentDescriptor } from '../../packages/cms/src/media/site/library-save-attachment.js';
import { buildListPendingChatAttachmentsTool } from '../../packages/cms/src/media/site/list-pending-chat-attachments.js';
import { buildPromoteChatAttachmentTool } from '../../packages/cms/src/media/site/promote-chat-attachment.js';
import { buildMediaViewImageAgentToolCatalog } from '../../packages/cms/src/media/site/view-image-tool.js';
import { createMediaViewVideoCatalog } from '../../packages/cms/src/media/site/view-video-tool.js';
import { menusAgentToolCatalog } from '../../packages/cms/src/navigation/agent-tools.js';
import { createPagesAgentToolCatalog } from '../../packages/cms/src/pages/agent-tools.js';
import { createPostAgentToolCatalog } from '../../packages/cms/src/posts/agent-tools.js';
import { contentStatsAgentToolCatalog } from '../../packages/cms/src/posts/content-stats-tool.js';
import { createPostPreviewAgentToolCatalog } from '../../packages/cms/src/posts/preview-tool.js';
import { publishContentAgentToolCatalog } from '../../packages/cms/src/publish/content/agent-tools.js';
import { catalog as publishDisconnectCatalog } from '../../packages/cms/src/publish/content/disconnect-tool.js';
import { toolMetadata as publishMetadata } from '../../packages/cms/src/publish/content/tool-metadata.js';
import { getRedirectsAgentToolCatalog } from '../../packages/cms/src/redirects/agent-tools.js';
import { getSeoAgentToolCatalog } from '../../packages/cms/src/seo/agent-tools.js';
import { uiLocalesAgentToolCatalog } from '../../packages/cms/src/settings/site/ui-locales-tool.js';
import { describeVisitorTool } from '../../packages/cms/src/settings/site/visitor-tools-registrations.js';
import { createSiteInspectionAgentToolCatalog } from '../../packages/cms/src/site-inspection/agent-tools.js';
import { createTaxonomyAgentToolCatalog } from '../../packages/cms/src/taxonomy/agent-tools.js';
import { toolMetadata as taxonomyMetadata } from '../../packages/cms/src/taxonomy/site/tool-metadata.js';
import { buildTrashAgentToolCatalog } from '../../packages/cms/src/trash/agent-tools.js';
import { createPermanentDeleteAgentToolCatalog, createPermanentDeleteSpecs } from '../../packages/cms/src/trash/permanent/agent-tools.js';
import { buildTrashItemAgentToolCatalog } from '../../packages/cms/src/trash/trash-item-tool.js';
import { widgetsAgentToolCatalog } from '../../packages/cms/src/widgets/agent-tools.js';
import { getWorkspaceAgentToolCatalog } from '../../packages/cms/src/workspace/agent-tools.js';
import type { AssetSourceSchema } from '../../packages/core/src/contracts/site/asset-transfer-tool-ports.js';
import type { AgentToolDefinition, ToolDescriptor, ToolMetadataById } from '../../packages/core/src/index.js';
import { createSearchEnricher } from '../../packages/core/src/tool-catalog-memory.js';
import { toolMetadata as changeSetsMetadata } from '../../packages/core/src/tool-metadata/change-sets.js';
import { toolMetadata as commentsMetadata } from '../../packages/core/src/tool-metadata/comments.js';
import { toolMetadata as duplicationMetadata } from '../../packages/core/src/tool-metadata/content-duplication.js';
import { toolMetadata as contentTypesMetadata } from '../../packages/core/src/tool-metadata/content-types.js';
import { toolMetadata as databaseMetadata } from '../../packages/core/src/tool-metadata/database.js';
import { toolMetadata as databaseTransferMetadata } from '../../packages/core/src/tool-metadata/database-transfer.js';
import { toolMetadata as recoveryMetadata } from '../../packages/core/src/tool-metadata/recovery.js';
import { toolMetadata as dnsMetadata } from '../../packages/core/src/tool-metadata/domain-dns.js';
import { toolMetadata as entriesMetadata } from '../../packages/core/src/tool-metadata/entries.js';
import { toolMetadata as copyMetadata } from '../../packages/core/src/tool-metadata/files-copy.js';
import { toolMetadata as formsMetadata } from '../../packages/core/src/tool-metadata/forms.js';
import { toolMetadata as fsMetadata } from '../../packages/core/src/tool-metadata/fs-files.js';
import { toolMetadata as imageMetadata } from '../../packages/core/src/tool-metadata/image-transform.js';
import { toolMetadata as generationMetadata } from '../../packages/core/src/tool-metadata/media-generation.js';
import { toolMetadata as importMetadata } from '../../packages/core/src/tool-metadata/media-import.js';
import { toolMetadata as conversionMetadata } from '../../packages/core/src/tool-metadata/media-video-conversion.js';
import { toolMetadata as mediaMetadata } from '../../packages/core/src/tool-metadata/media.js';
import { toolMetadata as navigationMetadata } from '../../packages/core/src/tool-metadata/navigation.js';
import { toolMetadata as pagesMetadata } from '../../packages/core/src/tool-metadata/pages.js';
import { toolMetadata as permanentDeleteMetadata } from '../../packages/core/src/tool-metadata/permanent-delete.js';
import { toolMetadata as postMetadata } from '../../packages/core/src/tool-metadata/post.js';
import { toolMetadata as redirectsMetadata } from '../../packages/core/src/tool-metadata/redirects.js';
import { toolMetadata as seoMetadata } from '../../packages/core/src/tool-metadata/seo.js';
import { toolMetadata as settingsMetadata } from '../../packages/core/src/tool-metadata/settings.js';
import { toolMetadata as inspectionMetadata } from '../../packages/core/src/tool-metadata/site-inspection.js';
import { toolMetadata as sourceControlMetadata } from '../../packages/core/src/tool-metadata/source-control.js';
import { toolMetadata as trashMetadata } from '../../packages/core/src/tool-metadata/trash.js';
import { toolMetadata as visitorMetadata } from '../../packages/core/src/tool-metadata/visitor-tools.js';
import { toolMetadata as widgetMetadata } from '../../packages/core/src/tool-metadata/widgets.js';
import { toolMetadata as workspaceMetadata } from '../../packages/core/src/tool-metadata/workspace.js';
import { createToolRegistry } from '../../packages/core/src/tool-registry.js';
import { scheduler } from '../../packages/daemon/src/__tests__/surface-fixture.js';
import { registerToolGapList } from '../../packages/daemon/src/host/tool-gaps.js';
import { createSurfaceExchangeStore as createRenderExchangeStore } from '../../packages/daemon/src/surface-exchanges.js';
import { createRecoveryAgentToolCatalog } from '../../packages/db/src/recovery/agent-tools.js';
import { getDatabaseAgentToolCatalog } from '../../packages/db/src/tools/database-catalog.js';
import { databaseTransferAgentToolCatalog } from '../../packages/db/src/tools/transfer-catalog.js';
import { dnsChangeAgentToolCatalog } from '../../packages/devops/src/dns/site/dns-tools.js';
import { mailDnsAgentToolCatalog } from '../../packages/devops/src/dns/site/mail-dns-tools.js';
import { domainDnsAgentToolCatalog } from '../../packages/devops/src/dns/site/tools.js';
import { createSourceControlAgentToolCatalog } from '../../packages/devops/src/source-control/site/agent-tools.js';
import { fileReadToolDescriptor } from '../../packages/file-processor/src/base/tool.js';
import { mailboxTools } from '../../packages/mcp/src/server/mailbox.js';
import { assembleRunToolHost } from '../../packages/mcp/src/server/run-tool-host.js';
import { createToolResultPages } from '../../packages/mcp/src/server/tool-result-pages.js';
import { buildRegistration, createSurfaceExchangeStore } from '../../packages/mcp/src/tools/ask-choice/__tests__/fixtures.js';
import { A2UI_DISPLAY_ONLY_PROPERTY, createLabCatalog, parseAgentToRendererMessage } from '../../packages/protocol/src/a2ui/index.js';
import { assertToolCatalogFindability, buildToolCatalogQuery, createMemoryCatalogStoreFactory, type CatalogBuilderArgs, type ToolCatalogQuery } from '../../packages/registry/src/tool-catalog-builder/index.js';

function descriptorsFrom(
  definitions: readonly (Pick<AgentToolDefinition, 'name' | 'description' | 'purpose' | 'metadata' | 'inputSchema'>)[],
  metadata: ToolMetadataById = {},
): ToolDescriptor[] {
  return definitions.map(({ name, description, purpose, inputSchema, metadata: authored }) => ({
    id: name,
    description,
    ...(inputSchema === undefined ? {} : { inputSchema }),
    ...(purpose === undefined ? {} : { purpose }),
    metadata: authored ?? metadata[name] ?? {},
  }));
}

function renderDescriptors(): ToolDescriptor[] {
  const name = 'assistant_render_ui';
  return createRenderUiToolRegistrations({
    tool: {
      name,
      description: 'Show a visual in the conversation.',
      sideEffects: 'none',
      authorization: { permission: 'chat.render' },
      inputSchema: { type: 'object', properties: { components: { type: 'array', description: 'Display elements.' } } },
    },
    exchanges: createRenderExchangeStore({ scheduler, clock: { nowMs: Date.now }, idGenerator: { newId: randomUUID }, defaultChannel: 'a2ui' }),
    parseAgentMessage: parseAgentToRendererMessage,
    catalog: createLabCatalog({}),
    displayOnlyProperty: A2UI_DISPLAY_ONLY_PROPERTY,
    copy: { noSurfaceChannelNote: 'No display available.', renderedNote: 'Displayed.', rejectedNote: 'Display refused.' },
    registration: { domain: 'assistant', catalogModule: 'assistant', metadata: assistantMetadata, derivedRisk: new Map([[name, 'none']]) },
  }).map(({ descriptor }) => descriptor);
}

const unused = (): never => { throw new Error('Findability must not run a tool handler.'); };
const deny = { authorize: () => 'deny' as const };

function companionDescriptors(): readonly ToolDescriptor[] {
  const registry = createToolRegistry({});
  registerToolGapList({ registry, identity: { principal: { id: 'owner' } },
    conversations: { listToolGaps: async () => [] }, description: 'Read recent records of missing tools.' });
  const charts = createSavedCharts({
    store: { get: unused, list: unused, insert: unused, change: unused },
    parseChart: unused, mintId: unused, now: unused,
  });
  return [
    ...registry.list({}),
    ...renderDescriptors(),
    ...createSavedChartToolRegistrations({ charts, policy: deny }).map(({ descriptor }) => descriptor),
    ...descriptorsFrom([...assistantHistoryToolCatalog.values()], assistantHistoryToolMetadata),
    fileReadToolDescriptor,
    buildRegistration(createSurfaceExchangeStore()).descriptor,
  ];
}

function postDescriptors(): ToolDescriptor[] {
  return descriptorsFrom([
    ...createPostAgentToolCatalog({
      editGuidance: 'Read the current post before editing.',
      featuredImageSchema: { type: 'string', description: 'Image id.' },
      postIdSchema: { type: 'string', description: 'Post id.' },
      tiptapDocSchema: { type: 'object', description: 'Post body.' },
      copy: { contentPostRead: 'content_post_get', navigate: 'navigation.open', menuRead: 'menus_get_menu',
        updateMenuTree: 'menus_update_menu_tree', fetchPublishedPage: 'fetch_published_page',
        postPreview: 'content_post_preview', trashRestoreItem: 'trash_restore_item' },
    }),
    ...createPostPreviewAgentToolCatalog({ fetchPublishedPageToolId: 'fetch_published_page', fetchLiveUrlToolId: 'fetch_live_url' }),
    ...contentStatsAgentToolCatalog,
  ], postMetadata);
}

const assetSourceSchema: AssetSourceSchema = {
  type: 'object', additionalProperties: false, required: ['root'],
  properties: {
    root: { type: 'string', enum: ['site', 'picked', 'theme', 'media'] },
    path: { type: 'string', minLength: 1, description: 'File path relative to the root.' },
    themeId: { type: 'string', minLength: 1, description: 'Theme id for a theme source.' },
  },
};

function mediaDescriptors(): ToolDescriptor[] {
  const browseId = 'media_list_assets';
  const folders = createMediaFolders({
    repo: { get: unused, getItem: unused, list: unused, listAssets: unused, transaction: unused },
    mintId: unused, now: unused,
  });
  const folderTools = createMediaFolderToolRegistrations({ folders, policy: deny });
  const downloads = createDownloadToolRegistrations({
    policy: deny, confirm: unused, listDestinations: unused, getReceipt: unused,
    resolveTarget: unused, inspectSource: unused, withSource: unused, stage: unused,
  });
  const attachments = [
    buildListPendingChatAttachmentsTool({ getStore: unused }).descriptor,
    buildPromoteChatAttachmentTool({ getStore: unused, mediaUploadHandler: unused, readFile: unused, isAttachmentRejected: unused, encodeBase64: unused }).descriptor,
    librarySaveAttachmentDescriptor({ description: 'Current message attachments are available for private saving.' }),
  ];
  return [
    ...descriptorsFrom(mediaAgentToolCatalog, mediaMetadata),
    ...descriptorsFrom(buildMediaImportAgentToolCatalog({ fsRootIds: ['site'], fsFolderReadRecovery: 'Choose an available folder.', mediaAssetReadToolId: browseId }), importMetadata),
    ...descriptorsFrom([...buildMediaGenerationAgentToolCatalog({ imageModelIds: ['example-model'], mediaAssetReadToolId: browseId }),
      ...mediaProvidersAgentToolCatalog], generationMetadata),
    ...descriptorsFrom([...buildMediaViewImageAgentToolCatalog({ mediaAssetReadToolId: browseId, mediaMetadataWriteToolId: 'media_update_metadata' }),
      ...createMediaViewVideoCatalog({ mediaAssetReadToolId: browseId })], mediaMetadata),
    ...descriptorsFrom([convertVideoToolDefinition], conversionMetadata),
    ...descriptorsFrom(buildImageTransformAgentToolCatalog({ sourceSchema: assetSourceSchema, fsReadPermission: 'content.read' }), imageMetadata),
    ...descriptorsFrom(buildFilesCopyAgentToolCatalog({ sourceSchema: assetSourceSchema, fsReadPermission: 'content.read' }), copyMetadata),
    ...[...folderTools, ...downloads].map(({ descriptor }) => descriptor),
    ...attachments,
  ];
}

function settingsDescriptors(): ToolDescriptor[] {
  const visitorTools = ['visitor_tools_list', 'visitor_tool_configure'] as const;
  return [
    ...descriptorsFrom(uiLocalesAgentToolCatalog, settingsMetadata),
    ...descriptorsFrom(getWorkspaceAgentToolCatalog().filter(({ inputSchema }) => inputSchema !== undefined), workspaceMetadata),
    ...descriptorsFrom(visitorTools.map(name => describeVisitorTool({ tool: {
      name,
      description: 'Manage visitor assistant access.',
      authorization: { permission: 'settings.read' },
      sideEffects: name === 'visitor_tools_list' ? 'none' : 'mutates-durable-state',
    }, metadata: visitorMetadata }))),
  ];
}

function cmsDescriptors(): ToolDescriptor[] {
  const permanentDeleteSpecs = createPermanentDeleteSpecs({ customCredentialIdSource: 'custom_credentials_list' });
  return [
    ...postDescriptors(),
    ...descriptorsFrom(createTaxonomyAgentToolCatalog({ termListToolId: 'taxonomy_list' }), taxonomyMetadata),
    ...descriptorsFrom(widgetsAgentToolCatalog, widgetMetadata),
    ...mediaDescriptors(),
    ...settingsDescriptors(),
    ...descriptorsFrom(entriesAgentToolCatalog, entriesMetadata),
    ...descriptorsFrom(contentTypesAgentToolCatalog.filter(({ inputSchema }) => inputSchema !== undefined), contentTypesMetadata),
    ...descriptorsFrom(formsAgentToolCatalog, formsMetadata),
    ...descriptorsFrom(buildTrashAgentToolCatalog({ kinds: ['post', 'media', 'comment'] }), trashMetadata),
    ...descriptorsFrom(buildTrashItemAgentToolCatalog({ kinds: ['post', 'media', 'comment'], presentation: {
      description: 'Move an existing item to the Trash.',
      entityTypeDescription: 'Kind of site item.',
      entityIdDescription: 'Id of the site item.',
      floorPermission: 'content.read',
      aliases: new Map(),
    } }), trashMetadata),
    ...descriptorsFrom(createPermanentDeleteAgentToolCatalog({ specs: permanentDeleteSpecs }), permanentDeleteMetadata),
    ...descriptorsFrom(createPagesAgentToolCatalog({ editHtmlPermission: 'content.write',
      authoringContract: 'Use the current page version.', editGuidance: 'Read the page first.' }), pagesMetadata),
    ...descriptorsFrom(getChangeSetsAgentToolCatalog(), changeSetsMetadata),
    ...descriptorsFrom(buildContentDuplicationAgentToolCatalog({ readToolName: 'content_read' }), duplicationMetadata),
    ...descriptorsFrom([...publishContentAgentToolCatalog, ...publishDisconnectCatalog], publishMetadata),
    ...descriptorsFrom(createSiteInspectionAgentToolCatalog({
      readPermission: 'content.read', capabilitiesVisibilityPermission: 'assistant.call', maxPathLength: 2048,
      bodyBytes: { defaultMax: 1000, hardMax: 4000 },
      descriptions: { profile: '', capabilities: '', live: '', published: '' },
    }), inspectionMetadata),
    ...descriptorsFrom(commentsAgentToolCatalog, commentsMetadata),
    ...descriptorsFrom(menusAgentToolCatalog, navigationMetadata),
    ...descriptorsFrom(getRedirectsAgentToolCatalog(), redirectsMetadata),
    ...descriptorsFrom(getSeoAgentToolCatalog(), seoMetadata),
    ...descriptorsFrom(getFsFilesAgentToolCatalog({
      rootIds: ['site'],
      rootDescriptors: [{ id: 'site', description: 'Site folder' }],
      maxFileBytes: 8192,
    }), fsMetadata),
  ];
}

async function hostDescriptors(): Promise<ToolDescriptor[]> {
  const { required } = await assembleRunToolHost({ runId: 'findability', resolveBaseUrl: () => 'http://localhost' }, {
    componentCatalog: true, activeContext: true, runManagement: true, agentList: true, messageRelayNonce: '0'.repeat(48),
  });
  return [
    ...descriptorsFrom([...required.tools, ...mailboxTools, createToolResultPages({}).tool]),
    ...descriptorsFrom([...domainDnsAgentToolCatalog, ...dnsChangeAgentToolCatalog, ...mailDnsAgentToolCatalog], dnsMetadata),
    ...descriptorsFrom(createSourceControlAgentToolCatalog({ credentialSaveToolId: 'save_credentials' }), sourceControlMetadata),
    ...companionDescriptors(),
    ...cmsDescriptors(),
  ];
}

function databaseDescriptors(): ToolDescriptor[] {
  const recovery = createRecoveryAgentToolCatalog({
    backupWorkflowGuidance: 'Review available backups before making changes.',
    restorePointIdSource: 'backup_list_restore_points',
  });
  // The reusable catalogs also declare unwired actions. Only published tools compete in search.
  return [
    ...descriptorsFrom(getDatabaseAgentToolCatalog().filter(({ inputSchema }) => inputSchema !== undefined), databaseMetadata),
    ...descriptorsFrom(recovery.filter(({ inputSchema }) => inputSchema !== undefined), recoveryMetadata),
    ...descriptorsFrom(databaseTransferAgentToolCatalog, databaseTransferMetadata),
  ];
}

function catalogInputs(descriptors: readonly ToolDescriptor[]): CatalogBuilderArgs {
  return {
    source: { list: () => descriptors },
    storeFactory: createMemoryCatalogStoreFactory({}),
    enricher: createSearchEnricher({ marker: ' — keywords: ', keywords: {}, questions: {} }),
    classifier: { classify: () => 'host' },
    clock: { nowMs: () => 0 },
  };
}

let descriptors: ToolDescriptor[];
let searchCatalog: ToolCatalogQuery;

beforeAll(async () => {
  descriptors = await hostDescriptors();
  searchCatalog = buildToolCatalogQuery(catalogInputs([...descriptors, ...databaseDescriptors()]));
});

test('host tools rank in the top three for each authored request', () => {
  const invalidQueries = descriptors.flatMap(({ id, metadata }) => {
    const count = metadata?.search?.queries?.length ?? 0;
    // Keep the minimum while allowing restored examples alongside the current examples.
    return count >= 3 ? [] : [{ id, count }];
  });
  expect(invalidQueries, 'Every tool must declare at least three requests').toEqual([]);
  const report = assertToolCatalogFindability(catalogInputs(descriptors));
  expect(report.queriesChecked).toBeGreaterThanOrEqual(descriptors.length * 3);
  console.info({ tools: descriptors.length, queries: report.queriesChecked, confusablePairs: report.confusablePairs });
});

test.each([
  ['translate to german', 'settings_list_ui_locales'],
  ['how many images do i have', 'media_list_assets'],
  ['tweak just this testimonial', 'pages_write_region'],
  ['has my dns propagated', 'domain_lookup_dns'],
  ['filter by source url', 'redirects_list'],
  ['take this off the footer', 'widgets_trash_instance'],
  ['where is my uploaded docx', 'library_list'],
  ['database schema dry run', 'database_plan_migrate_forward'],
  ['snapshot before the database upgrade', 'backup_create_restore_point'],
  ['what does the database audit trail say', 'database_query_timeline'],
  ['where are my recovery snapshots', 'database_list_restore_points'],
  ['is this page indexed in google', 'seo_analyze_entry'],
])('restored vocabulary ranks "%s" in the top three', (query, expected) => {
  expect(searchCatalog.search({ query }, { limit: 3 }).map(({ id }) => id)).toContain(expected);
});

test('restored vocabulary ranks "is my database healthy" first', () => {
  // The shortened vocabulary left health behind database migration in this catalog.
  expect(searchCatalog.search({ query: 'is my database healthy' }, { limit: 1 })[0]?.id).toBe('database_get_health');
});

async function shippedSearchDescriptors(): Promise<ToolDescriptor[]> {
  // Some registrations are assembled by the host. Their shared metadata still competes in
  // search, even when the reference fixture has no browser session or credential provider.
  const metadataDir = new URL('../../packages/core/src/tool-metadata/', import.meta.url);
  const files = (await readdir(metadataDir)).filter(name => name.endsWith('.ts'));
  const metadata = new Map<string, ToolDescriptor>();
  for (const file of files.sort()) {
    const { toolMetadata = {} } = await import(new URL(file, metadataDir).pathname) as { toolMetadata?: ToolMetadataById };
    for (const [id, entry] of Object.entries(toolMetadata)) metadata.set(id, { id, description: '', metadata: entry });
  }
  const shipped = [
    ...descriptors, ...databaseDescriptors(),
    ...PAGE_CAPABILITIES, ...NAVIGATION_CAPABILITIES,
    ...descriptorsFrom(createAgentPluginGuidanceCatalog({ permission: 'plugin.use', description: 'Load plugin guidance.' })),
    ...descriptorsFrom([...mailProviderAgentToolCatalog, ...mailStatusAgentToolCatalog, ...mailDeliveryAgentToolCatalog]),
  ];
  for (const descriptor of shipped) {
    const { metadata: copy = {} } = metadata.get(descriptor.id) ?? {};
    metadata.set(descriptor.id, { ...descriptor, metadata: { ...copy, ...descriptor.metadata } });
  }
  return [...metadata.values()];
}

function guidanceDescriptors(): ToolDescriptor[] {
  const pluginId = 'review-guide';
  return buildAgentPluginToolRegistrations({
    sources: [{
      id: 'agent_plugin_review_guide',
      pluginId,
      archiveDigest: 'fixture',
      description: 'Read review guidance.',
      searchSummary: 'Audit accessibility and read a file for review.',
      skills: [{ name: 'checklist', summary: '', markdown: '' }],
      defaultSkillName: 'checklist',
    }],
    gate: { isCallable: async () => true },
    withExtensionApprovalPolicy: ({ registration }) => registration,
    ports: { permissions: { use: 'plugin.use', enable: 'plugin.enable' } },
  }).map(({ descriptor }) => descriptor);
}

test('everyday requests rank the matching tool first', async () => {
  const [guidance] = guidanceDescriptors();
  const catalog = buildToolCatalogQuery(catalogInputs([...await shippedSearchDescriptors(), guidance!]));
  const idsFor = (query: string, limit: number) => catalog.search({ query }, { limit }).map(({ id }) => id);
  const requests = [
    ['what permissions exist', 'identity_policy_list_permissions'],
    ['save this API key', 'credential_save'],
    ['save this credential', 'credential_save'],
    ['what can this site do', 'site_describe_capabilities'],
    ['open the home page', 'page.navigate'],
    ['open a page by name', 'page.navigate'],
    ['open the plugin screen', 'page.navigate'],
    ['bring up the plugin screen', 'page.navigate'],
    ['show me the plugin screen', 'page.navigate'],
    ['take me to the plugin screen', 'page.navigate'],
    ['copy this page', 'content_duplicate'],
    ['read this file', 'fs_read_file'],
    ['set up spam checking for comments', 'comments_set_provider'],
    ['set up outgoing mail', 'mail_configure_provider'],
  ] as const;
  for (const [query, expected] of requests) {
    expect.soft(catalog.search({ query }, { limit: 1 })[0]?.id, query).toBe(expected);
  }
  expect(idsFor('what changes are waiting to be published', 2)).toContain('admin.publish_content');
  expect(idsFor('audit accessibility', 10)).toContain(guidance!.id);
  expect(idsFor('access', 1000)).not.toContain(guidance!.id);
  const fileHits = idsFor('read file', 1000);
  expect(fileHits).toContain(guidance!.id);
  expect(fileHits.indexOf('fs_read_file')).toBeLessThan(fileHits.indexOf(guidance!.id));
});
