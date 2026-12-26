import { describe, expect, it } from 'vitest';
import { createToolSearchIndex } from '../tool-search-ranker.js';
import { toolMetadata as comments } from '../tool-metadata/comments.js';
import { toolMetadata as credentials } from '../tool-metadata/custom-credentials.js';
import { toolMetadata as identity } from '../tool-metadata/identity.js';
import { createPluginRuntimeToolMetadata } from '../tool-metadata/plugin-runtime.js';
import { toolMetadata as settings } from '../tool-metadata/settings.js';

const rows = [
  { id: 'identity_role_assign', purpose: 'Assign a role to a user' },
  { id: 'identity_role_rename', purpose: 'Rename this role' },
  { id: 'identity_role_create', purpose: 'Create a role' },
  { id: 'identity_policy_list_permissions', purpose: 'List permissions granted by a policy',
    keywords: identity.identity_policy_list_permissions.search.keywords, searchPhrases: identity.identity_policy_list_permissions.search.queries },
  { id: 'content_read.custom_credential', purpose: 'Read content using a custom credential', keywords: 'email service api key' },
  { id: 'mail_configure_provider', purpose: 'Configure email service provider', keywords: 'save email provider settings api key' },
  { id: 'mail_list_providers', purpose: 'List email service providers', keywords: 'email service API providers' },
  { id: 'credential_save', purpose: 'Save an API key securely', keywords: credentials.credential_save.search.keywords },
  { id: 'sites_set_home', purpose: 'Set the home page in site settings', keywords: 'site settings home page' },
  { id: 'settings_get_raw', purpose: 'Read unmerged settings values' },
  { id: 'settings_get_effective', purpose: 'Read the current settings for a site', keywords: settings.settings_get_effective.search.keywords,
    searchPhrases: settings.settings_get_effective.search.queries },
  { id: 'page.navigate', purpose: 'Open a published page', keywords: 'open navigate go to show me a page' },
  { id: 'deployment_get_publish_history', purpose: 'Show publish history', keywords: 'site publish updates' },
  { id: 'deployment_diagnose_static_export', purpose: 'Diagnose why a site export failed', keywords: 'site publish updating' },
  { id: 'domain_check_dns', purpose: 'Check the site domain', keywords: 'site publish update DNS' },
  { id: 'publish_content_status', purpose: 'Check whether published site content is up to date',
    keywords: 'site publish updating status content sync', searchPhrases: ['Why is the site not showing my latest changes after publishing?'] },
  { id: 'settings_set_value', purpose: 'Change a site setting', keywords: 'turn on off comments plugin' },
  { id: 'comments_set_provider', purpose: 'Set the plugin providing comments', keywords: 'comments plugin' },
  { id: 'comments_update_settings', purpose: 'Update comments settings', keywords: 'turn off comments' },
  { id: 'plugins_set_enabled', purpose: 'Enable or disable an installed plugin', keywords: 'enable disable turn on turn off plugin' },
  { id: 'report_export', purpose: 'Export an accessibility report' },
  { id: 'page_inspect', purpose: 'Inspect accessibility attributes on a page' },
  { id: 'theme_list', purpose: 'List themes with accessibility labels' },
  { id: 'agent_plugin_inclusive_design', purpose: 'Load guidance for designing accessible interfaces', keywords: 'accessibility' },
  { id: 'archive_list', purpose: 'Browse archived documents' },
  { id: 'statement_download', purpose: 'Download billing statements' },
  { id: 'calendar_subscribe', purpose: 'Subscribe to a team calendar' },
  { id: 'recipe_scale', purpose: 'Scale recipe ingredient quantities' },
  { id: 'inventory_reconcile', purpose: 'Reconcile physical stock counts' },
  { id: 'shipment_track', purpose: 'Track an order shipment' },
  ...Array.from({ length: 8 }, (_, index) => ({ id: `preview_${index}`, purpose: 'Show an example preview' })),
];

const index = createToolSearchIndex({ rows });
const search = (query: string, limit?: number) => index.search({ query }, { limit }).map(hit => rows[hit.index]!.id);

describe('search intent with competing tools', () => {
  it.each([
    ['what can this role do', 'identity_policy_list_permissions', 3],
    ['save my email service API key', 'credential_save', 3],
    ['what are my site settings', 'settings_get_effective', 1],
    ['show me', 'page.navigate', 3],
    ['why isnt my site updating when i publish', 'publish_content_status', 3],
    ['turn off the comments plugin', 'plugins_set_enabled', 3],
    ['accessibility', 'agent_plugin_inclusive_design', 3],
  ] as const)('ranks %s', (query, tool, limit) => {
    expect(search(query, limit)).toContain(tool);
  });

  it('drops an incidental tail match behind a complete result, and keeps it for a sparse query', () => {
    const options = [
      { id: 'records_export', purpose: 'Export archived billing records' },
      { id: 'status', description: 'Read monthly billing metrics and activity for the workspace' },
    ];
    const catalog = createToolSearchIndex({ rows: options });
    const ranked = (query: string) => catalog.search({ query }).map(hit => options[hit.index]!.id);
    expect(ranked('export archived billing records')).toEqual(['records_export']);
    expect(ranked('billing outage')).toContain('status');
  });

  it.each([
    ['find archived documents', 'archive_list'],
    ['download my billing statement', 'statement_download'],
    ['subscribe to our calendar', 'calendar_subscribe'],
    ['scale the ingredients for a recipe', 'recipe_scale'],
    ['reconcile the stock count', 'inventory_reconcile'],
    ['track where my order shipment is', 'shipment_track'],
  ])('retrieves the right tool for a held-out query: %s', (query, tool) => {
    expect(search(query, 1)).toEqual([tool]);
  });
});

describe('declared operator requests', () => {
  const plugins = createPluginRuntimeToolMetadata({ pluginKeyword: 'host-plugin' });
  const declared = Object.entries({
    plugins_set_enabled: plugins.plugins_set_enabled.search,
    comments_update_settings: comments.comments_update_settings.search,
  }).map(([id, search]) => ({ id, keywords: [search.keywords, ...search.queries].join(' '), searchPhrases: search.queries }));
  const options = [
    { id: 'settings_set_value', purpose: 'Change a site setting', keywords: 'turn on off comments plugin' },
    { id: 'comments_set_provider', purpose: 'Set the plugin providing comments', keywords: 'turn off comments plugin' },
    ...declared,
  ];
  const catalog = createToolSearchIndex({ rows: options });

  it.each([
    ['turn off the comments plugin', 'plugins_set_enabled'],
    ['turn off comments on the site', 'comments_update_settings'],
  ])('puts the tool that declares %s first', (query, tool) => {
    expect(options[catalog.search({ query })[0]!.index]!.id).toBe(tool);
  });
});
