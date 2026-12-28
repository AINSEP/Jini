/** Moved classes in a neutral host: provider status and plugin mail. See `neutral-host.test.ts`. */
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { HttpClientPort, HttpRequest } from '@jini-ai/core/primitives';
import type { MailProviderSetting, MailSendLedgerPort, OutboundEmail } from '@jini-ai/core/contracts/mail';
import { createProviderStatusTools, PROVIDER_STATUS_TOOL_ID, type ProviderStatusRow } from '@jini-ai/agent-plugins/lifecycle/host-tools';
import { createHostMailer, createMailCatalog, createMailConfiguration, createMailContributions } from '@jini-ai/agent-plugins/lifecycle/mail';
import {
  createConsoleMailProvider, createMailPolicyWrapper, createMailProviderRegistry, createProviderMailer, createResolvedMailer,
  createSmtpMailProvider, defaultMailProviderSetup, fromPositionalMailer, parseMailProviderSetupProperty, toPluginHttpClient,
} from '@jini-ai/platform/mail';
import { removeDirectoryTree } from '@jini-ai/platform/fs';
import { createNeutralHost, seedBundledPlugin, type NeutralHost } from './support/index.ts';

let root: string;
let host: NeutralHost;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'neutral-host-'));
  host = createNeutralHost({ root });
});
afterEach(() => removeDirectoryTree({ root }));

describe('moved classes in a neutral host: provider status and mail', () => {
  it('provider status: reports configured providers with no product names', async () => {
    const secret = 'fake-provider-key-000000000000';
    const listed: string[] = [];
    let allowed = true;
    const tools = createProviderStatusTools({ metadata: {}, authorization: { permission: 'studio.providers.read' }, catalogModule: 'neutral-host',
      messages: { description: 'Read provider setup in the studio.', pluginIdDescription: 'Studio provider id.',
        unknownPlugin: ({ pluginId }) => `Unknown studio provider ${String(pluginId)}.`, unexpectedInput: 'Studio provider status accepts only pluginId.' } });
    const row = (pluginId: string): ProviderStatusRow => {
      const configured = host.settings.read({ workspaceId: host.workspaceId, key: pluginId }) !== undefined;
      return { pluginId, fields: [{ name: 'apiKey', label: 'API key', secret: true, required: true }], settingsCard: { tool: 'credential_save', input: { kind: 'provider-settings', target: pluginId } },
        enabled: true, configured, missing: configured ? [] : ['API key'], store: 'site', appliesAt: 'now', usedByThisSite: false, usedBy: [] };
    };
    for (const registration of tools.buildProviderStatusRegistrations({ ports: {
      list: async () => { listed.push('list'); return [row('posthog'), row('sentry')]; },
      authorize: async () => { if (!allowed) throw new Error('studio: not allowed'); },
    } })) host.dispatcher.register({ registration });
    host.settings.write({ workspaceId: host.workspaceId, key: 'sentry', value: { apiKey: secret } });

    const before = host.counters.snapshot();
    const all = await host.dispatcher.dispatch({ toolId: PROVIDER_STATUS_TOOL_ID, input: {} });
    expect(all.result.status).toBe('completed');
    expect((all.result.output as { providers: ProviderStatusRow[] }).providers.map(provider => [provider.pluginId, provider.configured, provider.missing]))
      .toEqual([['posthog', false, ['API key']], ['sentry', true, []]]);
    const one = await host.dispatcher.dispatch({ toolId: PROVIDER_STATUS_TOOL_ID, input: { pluginId: 'sentry' } });
    expect((one.result.output as { providers: ProviderStatusRow[] }).providers).toHaveLength(1);
    const delta = host.counters.since({ before });
    expect([delta.fileReads, delta.vaultListCalls, delta.sealerOpens, delta.trustedPackageScans]).toEqual([0, 0, 0, 0]);
    expect(JSON.stringify([all.result, one.result])).not.toContain(secret);
    // The wording is the host's own, and the rows name only the plugins.
    expect(tools.providerStatusAgentToolCatalog[0]!.description).toContain('Read provider setup in the studio.');

    const unknown = await host.dispatcher.dispatch({ toolId: PROVIDER_STATUS_TOOL_ID, input: { pluginId: 'sentyr' } });
    expect(unknown.result.status).not.toBe('completed');
    expect(JSON.stringify(unknown.result)).toContain('Unknown studio provider sentyr.');
    allowed = false;
    listed.length = 0;
    expect((await host.dispatcher.dispatch({ toolId: PROVIDER_STATUS_TOOL_ID, input: {} })).result.status).not.toBe('completed');
    expect(listed).toEqual([]);
  });

  it('mail: loads adapters, selects a provider and sends through the host mailer', async () => {
    await seedBundledPlugin({ host, pluginId: 'resend' });
    const requests: HttpRequest[] = [];
    const httpClient: HttpClientPort = { send: async ({ request }) => { requests.push(request); return { status: 200, headers: {}, bodyText: '{"id":"studio-send"}' }; } };
    const contributions = createMailContributions({ filename: 'jini-mail-adapters.json', parseSetup: parseMailProviderSetupProperty,
      defaultCredentialLabel: ({ label }) => `Studio ${label}`, abi: { fromPositionalMailer, toPluginHttpClient },
      loadFromSource: async () => { throw new Error('this host loads installed plugins only'); } });
    const catalog = createMailCatalog({ mailEngine: { createRegistry: createMailProviderRegistry, builtins: { console: createConsoleMailProvider, smtp: createSmtpMailProvider } },
      mailHostText: { smtpCredentialLabel: 'Studio SMTP', smtpSetup: { fields: [] }, credentialCategory: 'ops' }, defaultSetup: defaultMailProviderSetup,
      contributeMailProviders: contributions.contributeMailProviders });
    const loadAdapters = () => contributions.loadMailAdapterRegistry({ workspaceId: host.workspaceId }, { loadContributions: host.lifecycle.loadPluginContributions });
    const loadCatalog = () => {
      host.counters.add({ name: 'mailCatalogLoads' });
      return catalog.loadMailProviderCatalog({ loadMailAdapters: loadAdapters, createSmtpTransport: () => { throw new Error('this host has no SMTP'); }, log: () => {} });
    };
    const configuration = createMailConfiguration({ mailHostText: { localOnly: 'Local only', missingCredential: ({ label }) => `Missing ${label}` } });
    const ledger: MailSendLedgerPort = { reserve: async () => { host.counters.add({ name: 'mailLedgerCalls' }); return { status: 'reserved' }; },
      mark: async () => { host.counters.add({ name: 'mailLedgerCalls' }); } };
    const apiKey = 'fake-mail-key-000000000000';
    const label = () => host.settings.read({ workspaceId: host.workspaceId, key: 'mail-credential' }) as string | undefined;
    let setting: MailProviderSetting = { transactional: null, bulk: null };
    let revision = 1;
    const facts = () => (label() === undefined ? [] : [{ id: 'mail-key', label: label()!, updatedAt: String(revision) }]);
    const resolved = createResolvedMailer({ workspaceId: host.workspaceId, mode: 'production', httpClient,
      providerSetting: { read: async () => { host.counters.add({ name: 'mailSettingsReads' }); return setting; }, write: async ({ setting: next }) => { setting = next; } },
      credentials: { readFact: async ({ label: wanted }) => facts().find(fact => fact.label === wanted), resolve: async () => (label() === undefined ? null : { token: apiKey }) },
      listCredentialFacts: async () => { host.counters.add({ name: 'mailCredentialListCalls' }); host.counters.add({ name: 'mailCredentialRows' }, { by: facts().length }); return facts(); },
      loadCatalog, createProviderMailer: ({ provider, credential }) => createProviderMailer({ provider, credential, httpClient }),
      describeProviders: configuration.describeMailProviders, unconfiguredMessage: () => 'Choose a provider',
      missingCredentialReason: ({ label: wanted }) => `Missing ${wanted}`, credentialFailureReason: () => 'Cannot read key',
    }, { warn: () => {}, wrapProviderMailer: createMailPolicyWrapper({ ledger, suppression: { isSuppressed: async () => false, suppress: async () => {} },
      readTestMode: async () => ({ mode: 'off' }), resendPolicy: () => 'never' }) });
    const mail = createHostMailer({ resolved, operations: {}, selection: {
      ready: async () => {}, loadCatalog, readSelection: async () => ({ setting, revisionSeq: revision }),
      writeSelection: async ({ value }) => { setting = value; revision++; }, installedProviderIds: async () => (await loadAdapters()).list().map(adapter => adapter.descriptor.id),
      toggle: async ({ enabled }: { enabled: boolean }) => ({ enabled }), isRevisionConflict: () => false,
    } });
    const message: OutboundEmail = { workspaceId: host.workspaceId, from: { email: 'sender@example.test' }, to: { email: 'reader@example.test' }, subject: 'Hello', text: 'Body' };
    const send = (idempotencyKey: string) => mail.mailer.send({ message, workspaceId: host.workspaceId, idempotencyKey, sourceContext: { module: 'studio' } });

    const loaded = await loadAdapters();
    expect([loaded.list().map(adapter => adapter.descriptor.id), loaded.refusals]).toEqual([['resend'], []]);
    await mail.ready;
    await mail.selectProvider({ id: 'resend', principalId: 'owner' });
    expect(setting.transactional).toBe('resend');

    // Selected but with no saved key: nothing leaves the host and the ledger is untouched.
    const beforeMissing = host.counters.snapshot();
    const missing = await send('without-a-key');
    expect(missing.ok).toBe(false);
    expect(requests).toEqual([]);
    expect(host.counters.since({ before: beforeMissing }).mailLedgerCalls).toBe(0);

    host.settings.write({ workspaceId: host.workspaceId, key: 'mail-credential', value: loaded.list()[0]!.descriptor.credentialLabel });
    revision++;
    const before = host.counters.snapshot();
    const sent = await send('with-a-key');
    const delta = host.counters.since({ before });
    expect(sent.ok).toBe(true);
    expect(requests).toHaveLength(1);
    expect(requests[0]!.headers.Authorization).toBe(`Bearer ${apiKey}`);
    expect(delta.mailLedgerCalls).toBe(2);
    expect([delta.mailSettingsReads, delta.mailCredentialListCalls, delta.mailCredentialRows, delta.mailCatalogLoads]).toEqual([1, 0, 0, 1]);
    expect(JSON.stringify([missing, sent, await mail.status()])).not.toContain(apiKey);
  });
});
