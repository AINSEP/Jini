import { describe, expect, it } from 'vitest';
import { createOtherCredentialsController } from '../controllers/other-credentials.controller.js';
import { createAccessTokensController } from '../controllers/access-tokens.controller.js';
import { credentialStore, otherWritePermission } from '../rules.js';
import { OTHER_STORES } from '../models.js';
import { securityModule } from '../security.module.js';
import { createMemoryOtherCredentials, createMemoryPublishCredentials, createMemorySecurityApi } from '../adapters/memory.js';
import { runPublishCredentialsConformance, runSecurityApiConformance } from '../conformance/security-api.conformance.js';
import type { CredentialStorePort, SecurityApiPort } from '../ports.js';
import type { OtherCredentialSummary } from '../models.js';

const providers = [{ kind: 'source-control' as const, id: 'git', label: 'Git host', vendorLabel: 'Git vendor', category: 'source-control' as const, tokenField: 'token', fields: [] }];

/** Wraps a conforming memory API, swapping one store method to model a misbehaving backend. */
function withSourceControl(api: SecurityApiPort, patch: Partial<CredentialStorePort>): SecurityApiPort {
  return { ...api, sourceControl: { ...api.sourceControl, ...patch } };
}

describe('runSecurityApiConformance refusals', () => {
  it('fails a backend that echoes the saved secret and still removes what it created', async () => {
    const api = createMemorySecurityApi({ providers });
    const leaky = withSourceControl(api, {
      create: async (required, optional) => {
        const row = await api.sourceControl.create(required, optional);
        return { ...row, label: `${row.label} ${JSON.stringify(required.connection)}` };
      },
    });
    await expect(runSecurityApiConformance({ createApi: () => leaky, provider: providers[0]! }))
      .rejects.toThrow('Security contract: create cannot return secret');
    await expect(api.sourceControl.list({}, {})).resolves.toEqual([]);
  });

  it('fails a backend that writes even though the request was aborted', async () => {
    const api = createMemorySecurityApi({ providers });
    const ignoresAbort = withSourceControl(api, {
      create: (required) => api.sourceControl.create(required, {}),
    });
    await expect(runSecurityApiConformance({ createApi: () => ignoresAbort, provider: providers[0]! }))
      .rejects.toThrow('Security contract: aborted mutation writes nothing');
  });
});

describe('runPublishCredentialsConformance refusals', () => {
  const connection = { providerId: 'cdn', token: 'fake-one' };
  it('fails a client whose list carries no known execution mode', async () => {
    const client = createMemoryPublishCredentials({});
    // A backend outside the typed contract can send any string; the conformance check exists for exactly that.
    const odd = { ...client, listPublishCredentials: async () => ({ credentials: [], executionMode: 'cloud-magic' as never }) };
    await expect(runPublishCredentialsConformance({ createClient: () => odd, connection }))
      .rejects.toThrow(/^Publish credential contract: list carries the server executionMode$/);
  });
  it('fails a client that echoes the secret on verify and still deletes what it created', async () => {
    const client = createMemoryPublishCredentials({});
    const leaky = { ...client, verifyPublishCredential: async () => ({ verification: { status: 'valid' as const, message: 'fake-one', checkedAt: 't' } }) };
    await expect(runPublishCredentialsConformance({ createClient: () => leaky, connection }))
      .rejects.toThrow(/^Publish credential contract: verify returns a three-way status$/);
    expect((await client.listPublishCredentials({})).credentials).toEqual([]);
  });
});

function mediaRow(overrides: Partial<OtherCredentialSummary> = {}): OtherCredentialSummary {
  return { store: 'media-provider', id: 'm1', label: 'Media', category: 'media', configured: true, supportsReplace: true, ...overrides };
}
const integrationGrants = ['security.read', 'admin.integrations.manage'];

describe('other-credentials controller write guards', () => {
  it('refuses to replace a credential its store cannot replace', async () => {
    const row = mediaRow({ supportsReplace: false });
    const c = createOtherCredentialsController({ api: createMemoryOtherCredentials({ rows: [row] }), permissions: integrationGrants });
    c.setDraft({ key: 'media-provider:m1', token: 'NEW' });
    await expect(c.replace({ row })).resolves.toBe(false);
    expect(c.getSnapshot().drafts).toEqual({ 'media-provider:m1': 'NEW' });
  });

  it('refuses to replace with no draft or a whitespace-only draft', async () => {
    const row = mediaRow();
    const c = createOtherCredentialsController({ api: createMemoryOtherCredentials({ rows: [row] }), permissions: integrationGrants });
    await expect(c.replace({ row })).resolves.toBe(false);
    c.setDraft({ key: 'media-provider:m1', token: '   ' });
    await expect(c.replace({ row })).resolves.toBe(false);
    expect(c.getSnapshot().saving).toBe(false);
  });

  it('drops a queued write when the controller is disposed before its turn', async () => {
    const rows = [mediaRow({ id: 'a' }), mediaRow({ id: 'b' })];
    const api = createMemoryOtherCredentials({ rows }); const original = api.remove;
    const removed: string[] = []; let release!: () => void;
    api.remove = async (r, o) => { removed.push(r.id); if (r.id === 'a') await new Promise<void>(done => { release = done; }); await original(r, o); };
    const c = createOtherCredentialsController({ api, permissions: integrationGrants });
    const first = c.remove({ row: rows[0]! }); const second = c.remove({ row: rows[1]! });
    await Promise.resolve();
    c.dispose({}); release();
    await expect(first).resolves.toBe(false);
    await expect(second).resolves.toBe(false);
    expect(removed).toEqual(['a']);
  });

  it('surfaces a failed write on its row (SEC-13) and clears the saving flag', async () => {
    const row = mediaRow();
    const api = createMemoryOtherCredentials({ rows: [row] });
    api.remove = () => Promise.reject(new Error('backend detail'));
    const c = createOtherCredentialsController({ api, permissions: integrationGrants });
    await expect(c.remove({ row })).resolves.toBe(false);
    expect(c.getSnapshot().rowErrors).toEqual({ [`media-provider:${row.id}`]: 'Unable to update credential' });
    expect(c.getSnapshot().errors).toEqual({});
    expect(c.getSnapshot().saving).toBe(false);
  });
});

describe('security definitions', () => {
  it('routes credential stores and permissions through the exported rules', () => {
    const api = createMemorySecurityApi({ providers });
    expect(credentialStore({ api, kind: 'publish' })).toBe(api.publish);
    expect(otherWritePermission({ store: 'admin-byok' })).toBe('admin.assistant.manage');
    expect(OTHER_STORES).toContain('external-mcp');
    expect(typeof createAccessTokensController).toBe('function');
    expect(securityModule.id).toBe('security');
  });
});
