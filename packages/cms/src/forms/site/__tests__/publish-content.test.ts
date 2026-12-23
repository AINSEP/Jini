import { createRepoPublishHandler, gatewayDeps } from "../../../publish/content/repo-handler.js";
import assert from 'node:assert/strict';
import { test } from 'vitest';
import { InMemoryFormDefinitionRepo } from '../../repo.memory.js';
import { createFormDefinition, updateFormDefinition, setFormDefinitionStatus } from '../../write-service.js';
import { executeCommand } from '../../../core/index.js';
import { InMemoryChangeSetRepo } from '../../../core/commands/repo.memory.js';
import { contributeFormPublish } from '../publish-content.js';

// The write service requires at least one valid field descriptor.
const field = { id: 'email', label: 'Email', type: 'email' as const, required: true };

function makeHandler(repo: InMemoryFormDefinitionRepo) {
  let next = 0;
  const bind = (deps: Parameters<Parameters<typeof contributeFormPublish>[0]['createFormDefinition']>[0]['deps']) => ({ ...deps, permission: 'admin.forms.manage', reservedSlugs: new Set<string>() });
  const contributor = contributeFormPublish({ createRepoPublishHandler, gatewayDeps, tableKey: 'forms', permission: 'admin.forms.manage', executeCommand,
    createFormDefinition: ({ deps, input }) => { const { notify, ...values } = input; return createFormDefinition({ deps: bind(deps), input: values }, { notify, outbox: deps.outbox }); },
    updateFormDefinition: ({ deps, input }, { expectedVersion }) => updateFormDefinition({ deps: bind(deps), input }, { outbox: deps.outbox, expectedVersion }),
    setFormDefinitionStatus: ({ deps, input }, { expectedVersion }) => setFormDefinitionStatus({ deps: bind(deps), input }, { outbox: deps.outbox, expectedVersion }),
  });
  return contributor.build({ workspaceId: 'ws', clock: { nowMs: () => 0 }, idGen: { newId: () => `id-${++next}` }, ports: { form: { repo } },
    changeSets: new InMemoryChangeSetRepo(), authorize: async () => ({ allowed: true, reason: 'fixture' }),
    outbox: { enqueue: async () => {}, claimPending: async () => [], markDelivered: async () => {}, markFailed: async () => {} },
  });
}

test('source notification recipients never replace destination recipients', async () => {
  const repo = new InMemoryFormDefinitionRepo();
  const local = { enabled: true, recipients: ['local@example.com'] };
  await repo.create({ id: 'dest', workspaceId: 'ws', slug: 'contact', name: 'Contact', fields: [field], notify: local, status: 'active', createdAt: 'now', updatedAt: 'now', version: 1 });
  const handler = makeHandler(repo);
  await handler.apply({ entity: { entityType: 'form', id: 'contact', schemaVersion: 1, hashVersion: 1, contentHash: 'changed', requiredBlobs: [],
    state: { name: 'Updated', slug: 'contact', fields: [field], status: 'active', notify: { enabled: true, recipients: ['source@example.com'] } } },
    expectedVersion: 1, principalId: 'owner', idempotencyKey: 'form' });
  assert.deepEqual((await repo.findBySlug({ workspaceId: 'ws', slug: 'contact' }))?.notify, local);
});

/** Runs `edit` once, right after the nth read of the form by its slug: another writer landing mid-publish. */
class RacingRepo extends InMemoryFormDefinitionRepo {
  private reads = 0;
  constructor(private readonly race: { afterRead: number; edit: (repo: InMemoryFormDefinitionRepo) => Promise<void> }) { super(); }
  override async findBySlug(required: Parameters<InMemoryFormDefinitionRepo['findBySlug']>[0]) {
    const row = await super.findBySlug(required);
    this.reads += 1;
    if (this.reads === this.race.afterRead) await this.race.edit(this);
    return row;
  }
}

test('an edit made after the publish read the form is a conflict and stays saved', async () => {
  const stored = { id: 'dest', workspaceId: 'ws', slug: 'contact', name: 'Contact', fields: [field],
    notify: { enabled: false, recipients: [] }, status: 'active' as const, createdAt: 'now', updatedAt: 'now', version: 1 };
  const repo = new RacingRepo({ afterRead: 1, edit: r => r.update({ ...stored, name: 'Edited here', version: 2 }) });
  await repo.create(stored);
  await assert.rejects(makeHandler(repo).apply({ entity: { entityType: 'form', id: 'contact', schemaVersion: 1, hashVersion: 1, contentHash: 'changed', requiredBlobs: [],
    state: { name: 'Published', slug: 'contact', fields: [field], status: 'disabled' } },
    expectedVersion: 1, principalId: 'owner', idempotencyKey: 'form' }), { rowOutcome: 'conflict' });
  const kept = await repo.findById({ workspaceId: 'ws', id: 'dest' });
  assert.deepEqual([kept?.name, kept?.status, kept?.version], ['Edited here', 'active', 2]);
});

test('packs a legacy form with canonical authoring defaults and applies the disabled status on create', async () => {
  const source = new InMemoryFormDefinitionRepo();
  await source.create({ id: 'source-id', workspaceId: 'ws', slug: 'booking', name: 'Booking',
    fields: [field], notify: { enabled: true, recipients: ['source@example.com'] },
    status: 'disabled', createdAt: 'now', updatedAt: 'now', version: 2 });
  const entities = [];
  for await (const entity of makeHandler(source).pack()) entities.push(entity);
  assert.deepEqual(entities.map(({ id, state }) => [id, state]), [['booking', {
    name: 'Booking', slug: 'booking', fields: [field], status: 'disabled',
    mode: 'builder', html: '', provider: { id: 'builtin', config: {} },
  }]]);
  const dest = new InMemoryFormDefinitionRepo();
  const handler = makeHandler(dest);
  const entity = entities[0]!;
  assert.equal(await handler.precheck({ entity }), null);
  const applied = await handler.apply({ entity, expectedVersion: undefined, principalId: 'owner', idempotencyKey: 'publish-booking' });
  assert.equal(applied.storedHash, (await handler.inspect({ id: 'booking' }))?.hash);
  assert.ok(applied.storedHash);
  const created = await dest.findBySlug({ workspaceId: 'ws', slug: 'booking' });
  assert.equal(created?.id, 'id-1');
  assert.equal(created?.status, 'disabled');
  assert.deepEqual(created?.notify, { enabled: false, recipients: [] });
});

test('a slug held in destination Trash is blocked at precheck and remains trashed', async () => {
  const repo = new InMemoryFormDefinitionRepo();
  const trashed = { id: 'dest', workspaceId: 'ws', slug: 'contact', name: 'Deleted Contact', fields: [],
    notify: { enabled: false, recipients: [] }, status: 'disabled' as const, createdAt: 'now', updatedAt: 'now', version: 3, deletedAt: '2026-11-20' };
  await repo.save(trashed);
  const handler = makeHandler(repo);
  const entity = { entityType: 'form', id: 'contact', schemaVersion: 1, hashVersion: 1, contentHash: 'incoming', requiredBlobs: [],
    state: { name: 'New Contact', slug: 'contact', fields: [], status: 'active' } };
  assert.equal(await handler.inspect({ id: 'contact' }), null);
  assert.equal(await handler.precheck({ entity }), "form 'contact' is in the trash at this destination — restore it before publishing over it, or publishing would resurrect it as live content");
  assert.deepEqual(await repo.findAnyById({ workspaceId: 'ws', id: 'dest' }), trashed);
});

test('an HTML-mode form carries its markup to the write port only when the markup is a string; other modes never carry it', async () => {
  const calls: unknown[] = [];
  const definition = { id: 'created', workspaceId: 'ws', slug: 'signup', name: 'Signup', fields: [field], notify: { enabled: false, recipients: [] },
    status: 'active' as const, createdAt: 'now', updatedAt: 'now', version: 1 };
  const contributor = contributeFormPublish({ createRepoPublishHandler, gatewayDeps, tableKey: 'forms', permission: 'admin.forms.manage', executeCommand,
    createFormDefinition: async ({ input }) => { calls.push(input); return { definition }; },
    updateFormDefinition: async () => assert.fail('no destination row exists'),
    setFormDefinitionStatus: async () => assert.fail('the created status already matches'),
  });
  const handler = contributor.build({ workspaceId: 'ws', clock: { nowMs: () => 0 }, idGen: { newId: () => 'id' }, ports: { form: { repo: new InMemoryFormDefinitionRepo() } },
    changeSets: new InMemoryChangeSetRepo(), authorize: async () => ({ allowed: true, reason: 'fixture' }),
    outbox: { enqueue: async () => {}, claimPending: async () => [], markDelivered: async () => {}, markFailed: async () => {} } });
  const base = { name: 'Signup', slug: 'signup', fields: [field], status: 'active' };
  for (const state of [{ ...base, mode: 'html', html: '<form><label>Email<input name=email type=email REQUIRED></label></form>' }, { ...base, mode: 'html', html: null }, { ...base, mode: 'builder', html: '<form></form>' }]) {
    await handler.apply({ entity: { entityType: 'form', id: 'signup', schemaVersion: 1, hashVersion: 1, contentHash: 'h', requiredBlobs: [], state },
      expectedVersion: undefined, principalId: 'owner', idempotencyKey: `publish-${calls.length}` });
  }
  const sent = { workspaceId: 'ws', actor: { id: 'owner', kind: 'user' }, name: 'Signup', slug: 'signup', fields: [field] };
  assert.deepEqual(calls, [
    { ...sent, mode: 'html', html: '<label>Email<input name="email" type="email" REQUIRED></label>' },
    { ...sent, mode: 'html' },
    { ...sent, mode: 'builder' },
  ]);
});
