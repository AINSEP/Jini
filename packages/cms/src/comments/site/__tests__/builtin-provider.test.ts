import assert from 'node:assert/strict';
import { test } from 'vitest';
import type { CommentRepoPort } from '../../ports.js';
import type { CommentRecord, CommentsSettings } from '../../types.js';
import { createBuiltinCommentsProvider, BUILTIN_COMMENTS_DEFINITION, type BuiltinCommentsDeps } from '../builtin-provider.js';
import { ToolInputError } from '@jini-ai/core';
import { commentsModerationQueueRoute } from '../../../admin-http/routes/comments/moderation-queue.js';
import type { CommentsProviderBinding, CommentsProviderRegistry, CommentsSelectionStorePort } from '@jini-ai/core/contracts/site/comments-providers';
import type { PrincipalRepoPort } from '@jini-ai/core/contracts/site/user-management';
import { InMemorySettingsRepo } from '@jini-ai/core/settings';
import { createCommentsCapability, ensureCommentsProviderDefinition } from '../provider-selection.js';
import type { SetCommentsSettingsDeps } from '../settings.js';

const entry = { id: 'e', slug: 'post', title: 'Post', canonicalUrl: '/post', status: 'published' };
const row = (patch: Partial<CommentRecord> = {}): CommentRecord => ({ id: 'c', workspaceId: 's', entryId: 'e', parentId: null, threadRootId: 'c',
  depth: 0, status: 'approved', authorPrincipalId: null, authorName: 'Visitor', authorEmail: 'private@example.test', authorUrl: 'javascript:secret',
  authorIpHash: 'PRIVATE_IP_HASH', bodyText: 'Hello', spamScore: null, spamProvider: null, createdAt: '2026-01-01', updatedAt: '2026-01-01', version: 1, ...patch });
function fixture() {
  const calls: { query?: unknown; submit?: unknown; apply?: unknown; purge?: unknown; reads: number } = { reads: 0 };
  const settings: CommentsSettings = { enabled: true, requireModeration: true, maxDepth: 5, closeAfterDays: null, spamAutoRejectScore: .5, maxPerIpPerHour: 20 };
  let items = [row()]; let nextCursor: string | null = null; let accepted = true;
  const deps: BuiltinCommentsDeps = { siteId: 's', ready: Promise.resolve(), getSettings: async () => settings,
    repo: { listModerationQueue: async input => { calls.query = input; calls.reads++; return { items, nextCursor }; },
      findById: async ({ id }) => items.find(item => item.id === id) ?? null } as CommentRepoPort,
    ingress: { submit: async input => { calls.submit = input; return accepted ? { ok: true, comment: row({ status: 'pending' }), autoClassified: 'pending' } : { ok: false, reason: 'honeypot-tripped' }; } },
    writes: { applyModeration: async input => { calls.apply = input; return { ok: true }; }, purge: async input => { calls.purge = input; return { ok: true }; } },
  };
  return { calls, settings, deps, provider: createBuiltinCommentsProvider(deps), items: (value: CommentRecord[]) => { items = value; },
    cursor: (value: string | null) => { nextCursor = value; }, reject: () => { accepted = false; } };
}

test('public SSR escapes the corpus, omits private fields and gates status/entry/site with one 200-row query', async () => {
  const f = fixture();
  const corpus = [`<script>alert('x')</script>`, '" onmouseover="alert(1)', '</textarea><img src=x onerror=alert(1)>', '&lt;script&gt;', 'λ🙂\u202e'];
  f.items(corpus.map((value, index) => row({ id: `c${index}`, authorName: value, bodyText: value, depth: 500 })).concat([
    row({ id: 'held', status: 'pending', bodyText: 'HIDDEN_PENDING' }), row({ entryId: 'other', bodyText: 'HIDDEN_ENTRY' }), row({ workspaceId: 'other', bodyText: 'HIDDEN_SITE' }),
  ]));
  f.cursor('opaque+/=');
  const { html } = await f.provider.renderer.renderThread({ siteId: 's', entry, locale: 'en' }, { cursor: 'before' });
  assert.deepEqual(f.calls.query, { workspaceId: 's', entryId: 'e', status: 'approved', limit: 200, cursor: 'before' });
  for (const secret of ['private@example.test', 'PRIVATE_IP_HASH', 'javascript:secret', 'HIDDEN_PENDING', 'HIDDEN_ENTRY', 'HIDDEN_SITE', '<script>', '<img', ' onmouseover="']) assert.ok(!html.includes(secret), secret);
  assert.match(html, /&lt;script&gt;/);
  assert.match(html, /data-comment-depth="5"/);
  assert.match(html, /commentCursor=opaque%2B%2F%3D#comments/);
  assert.match(html, /method="post" action="\/api\/site\/comments"/);
  assert.match(html, /name="website"/);
  assert.match(html, /#comment-pending:not\(:target\),#comment-error:not\(:target\)\{display:none\}/, 'notices show only after the 303');
  assert.match(html, /name="returnTo" value="\/post"/);
  assert.equal(f.calls.reads, 1);
  assert.equal(BUILTIN_COMMENTS_DEFINITION.implementation, 'adapter');
});

test('rendering reads fresh settings and rows; disable and foreign sites cannot disclose data', async () => {
  const f = fixture();
  f.items([row({ depth: -10 })]);
  let rendered = await f.provider.renderer.renderThread({ siteId: 's', entry: { ...entry, canonicalUrl: 'https://site.test//evil.test' }, locale: 'en' });
  assert.match(rendered.html, /data-comment-depth="0"/);
  assert.match(rendered.html, /name="returnTo" value="\/"/);
  assert.ok(!rendered.html.includes('rel="next"'));
  f.items([row({ bodyText: 'Changed after approval' })]);
  rendered = await f.provider.renderer.renderThread({ siteId: 's', entry, locale: 'en' }, {});
  assert.match(rendered.html, /Changed after approval/);
  f.settings.enabled = false;
  assert.deepEqual(await f.provider.renderer.renderThread({ siteId: 's', entry, locale: 'en' }), { html: '' });
  assert.equal(f.calls.reads, 2);
  await assert.rejects(f.provider.renderer.renderThread({ siteId: 'foreign', entry, locale: 'en' }), /site mismatch/);
});

test('submission preserves CMS ingress, hash and honeypot; moderation keeps engine OCC and actor attribution', async () => {
  const f = fixture();
  const submission = { siteId: 's', entryId: 'e', parentId: null, authorName: 'Name', authorEmail: null, authorUrl: null, bodyRaw: 'Body', authorIpHash: 'hash', honeypotValue: '' };
  assert.deepEqual(await f.provider.submission.submit(submission), { ok: true, id: 'c', status: 'pending' });
  assert.deepEqual(f.calls.submit, { workspaceId: 's', entryId: 'e', parentId: null, authorName: 'Name', authorEmail: null, authorUrl: null, bodyRaw: 'Body', authorPrincipalId: null, ingressContext: { authorIpHash: 'hash', honeypotValue: '' } });
  f.reject();
  assert.deepEqual(await f.provider.submission.submit(submission), { ok: false, reason: 'honeypot-tripped' });
  await assert.rejects(f.provider.submission.submit({ ...submission, siteId: 'foreign' }), /site mismatch/);
  assert.equal((await f.provider.moderation.listQueue({ siteId: 's', status: 'pending', limit: 20 })).items.length, 1);
  assert.equal((await f.provider.moderation.get({ siteId: 's', id: 'c' }))?.id, 'c');
  assert.equal(await f.provider.moderation.get({ siteId: 's', id: 'missing' }), null);
  for (const [action, toStatus] of [['approve', 'approved'], ['mark_spam', 'spam'], ['trash', 'trash'], ['restore', 'approved']] as const) {
    const input = { siteId: 's', id: 'c', expectedVersion: 1, actorPrincipalId: 'owner', actorPluginId: 'assistant', note: null, action };
    assert.deepEqual(await f.provider.moderation.apply(input), { ok: true });
    assert.deepEqual(f.calls.apply, { workspaceId: 's', id: 'c', expectedVersion: 1, actorPrincipalId: 'owner', actorPluginId: 'assistant', note: null, action, toStatus });
  }
  assert.deepEqual(await f.provider.moderation.purge({ siteId: 's', id: 'c', actorPrincipalId: 'owner', note: null }), { ok: true });
  assert.deepEqual(f.calls.purge, { workspaceId: 's', id: 'c', actorPrincipalId: 'owner', note: null });
  f.settings.enabled = false;
  await assert.rejects(f.provider.moderation.apply({ siteId: 's', id: 'c', expectedVersion: 1, actorPrincipalId: 'owner', note: null, action: 'approve' }), /disabled/);
  assert.deepEqual(await f.provider.moderation.purge({ siteId: 's', id: 'c', actorPrincipalId: 'owner', note: null }), { ok: true }, 'erasure still works while disabled');
  await assert.rejects(f.provider.moderation.purge({ siteId: 'foreign', id: 'c', actorPrincipalId: 'owner', note: null }), /site mismatch/);
  assert.equal((await f.provider.moderation.listQueue({ siteId: 's', status: 'pending', limit: 20 })).items.length, 1, 'disabled queue remains readable');
  await assert.rejects(f.provider.moderation.listQueue({ siteId: 'foreign', status: 'pending', limit: 20 }), /site mismatch/);
  await assert.rejects(f.provider.moderation.get({ siteId: 'foreign', id: 'c' }), /site mismatch/);
  // Admin reads use the repository route even while public rendering and moderation writes are disabled.
  const queue = await commentsModerationQueueRoute.handle({
    input: { query: { status: 'pending', limit: '20' } }, context: { id: 'owner' },
    deps: { workspaceId: 's', commentRepo: f.deps.repo, outwardErrorMessage: ({ error }) => error.message },
    authorize: async input => { assert.deepEqual(input, { permission: 'comments.read', entityType: 'comment' }); },
  }, { signal: new AbortController().signal });
  assert.deepEqual(queue, { ok: true, value: { items: [row()], nextCursor: null } }, 'disabled queue remains readable');
  createBuiltinCommentsProvider(f.deps, {});
});

test('replies follow their parent; orphans and malformed cycles still render once, after the threads', async () => {
  const f = fixture();
  f.items([row({ id: 'a' }), row({ id: 'b' }), row({ id: 'a1', parentId: 'a', depth: 1 }), row({ id: 'a1x', parentId: 'a1', depth: 2 }),
    row({ id: 'orphan', parentId: 'earlier-page', depth: 1 }), row({ id: 'x', parentId: 'y', depth: 1 }), row({ id: 'y', parentId: 'x', depth: 1 })]);
  const { html } = await f.provider.renderer.renderThread({ siteId: 's', entry, locale: 'en' });
  assert.deepEqual([...html.matchAll(/<li id="comment-([^"]+)"/g)].map(match => match[1]), ['a', 'a1', 'a1x', 'b', 'orphan', 'x', 'y']);
});

test('a stale or hand-edited cursor falls back to the first page; other repo failures still surface', async () => {
  const f = fixture();
  const queries: unknown[] = [];
  const base = f.deps.repo.listModerationQueue;
  f.deps.repo.listModerationQueue = async input => {
    queries.push(input.cursor);
    if (input.cursor === 'gone') throw new ToolInputError({ message: 'invalid cursor' });
    if (input.cursor === 'boom') throw new Error('database down');
    return base(input);
  };
  const { html } = await f.provider.renderer.renderThread({ siteId: 's', entry, locale: 'en' }, { cursor: 'gone' });
  assert.deepEqual(queries, ['gone', undefined]);
  assert.match(html, /<a href="\/post#comments">First comments<\/a>/);
  assert.ok(!(await f.provider.renderer.renderThread({ siteId: 's', entry, locale: 'en' })).html.includes('First comments'));
  await assert.rejects(f.provider.renderer.renderThread({ siteId: 's', entry, locale: 'en' }, { cursor: 'boom' }), /database down/);
});

/** Host registry double preserves each registration and resolves it for the requested site. */
function registryFor(selections: CommentsSelectionStorePort): CommentsProviderRegistry {
  const bindings = new Map<string, CommentsProviderBinding>();
  const resolve: CommentsProviderRegistry['resolve'] = async ({ siteId, providerId }) => bindings.get(providerId)?.resolve({ siteId });
  return {
    register: (binding) => { bindings.set(binding.definition.id, binding); },
    get: ({ providerId }) => bindings.get(providerId)?.definition,
    has: ({ providerId }) => bindings.has(providerId),
    resolve,
    active: async ({ siteId }) => {
      const choice = await selections.read({ siteId });
      return { ...choice, adapter: choice.providerId === null ? undefined : await resolve({ siteId, providerId: choice.providerId }) };
    },
    select: async (input) => {
      if (!await selections.compareAndSet(input)) throw new Error('stale choice');
    },
  };
}

async function capabilityFixture() {
  const f = fixture();
  let ids = 0;
  const settings: SetCommentsSettingsDeps = {
    settingsRepo: new InMemorySettingsRepo(), clock: { nowMs: () => 0 }, ids: { newId: () => `setting-${++ids}` },
    principals: {} as PrincipalRepoPort, createPrincipalLookup: () => ({ findActiveById: async () => null }),
    authorize: async () => ({ allowed: true, reason: 'fixture' }),
  };
  await ensureCommentsProviderDefinition({ deps: settings, systemPrincipalId: 'bootstrap' });
  const make = (commentsReady = Promise.resolve(), settingsReady = Promise.resolve()) =>
    createCommentsCapability({
      siteId: 's', commentsReady, settingsReady, settings,
      module: { commentRepo: f.deps.repo, ingressPolicy: f.deps.ingress, writeService: f.deps.writes },
      createProviderRegistry: ({ selections }) => registryFor(selections),
    });
  return { f, make };
}

test('publishes the built-in provider only after both readiness ports and never resolves it for another site', async () => {
  const { make } = await capabilityFixture();
  let settingsReady!: () => void;
  const ready = new Promise<void>((resolve) => { settingsReady = resolve; });
  const { providers } = make(Promise.resolve(), ready);
  let resolved = false;
  const pending = providers.resolve({ providerId: 'built-in', siteId: 's' }).then((value) => { resolved = true; return value; });
  // Drain promise continuations without a timing guess; a provider that skipped the readiness gate would settle.
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(resolved, false);
  assert.equal(await providers.resolve({ providerId: 'built-in', siteId: 'other' }), undefined);
  settingsReady();
  const builtin = await pending;
  assert.equal(builtin?.kind, 'stored');
  assert.equal(providers.get({ providerId: 'built-in' })?.label, BUILTIN_COMMENTS_DEFINITION.label);
});

test('fallback for an unregistered choice preserves the stored revision, while explicit disable stops moderation but not erasure', async () => {
  const { f, make } = await capabilityFixture();
  const { providers, writeService } = make();
  await providers.select({ siteId: 's', providerId: 'deprecated-addon', actorPrincipalId: 'owner', expectedRevision: 0 });
  const fallback = await providers.active({ siteId: 's' });
  assert.equal(fallback.providerId, 'built-in');
  assert.equal(fallback.adapter?.kind, 'stored');
  assert.ok(fallback.revision > 0);
  const request = { workspaceId: 's', id: 'c', expectedVersion: 1, actorPrincipalId: 'owner', note: 'approved for publishing', action: 'approve' as const, toStatus: 'approved' as const };
  assert.deepEqual(await writeService.applyModeration(request), { ok: true });
  assert.deepEqual(f.calls.apply, request);
  // The stored adapter moderates only approve/mark_spam/trash/restore; a submit/unspam/purge action never reaches it.
  for (const action of ['submit', 'unspam', 'purge'] as const) {
    f.calls.apply = undefined;
    await assert.rejects(writeService.applyModeration({ ...request, action }), { message: 'Unsupported comments moderation action' });
    assert.equal(f.calls.apply, undefined);
  }
  await writeService.applyModeration({ ...request, workspaceId: 'other' }).then(
    () => assert.fail('foreign-site moderation unexpectedly succeeded'),
    (error: unknown) => assert.equal((error as Error).message, 'Comments site mismatch'),
  );

  await providers.select({ siteId: 's', providerId: null, actorPrincipalId: 'owner', expectedRevision: fallback.revision });
  const disabled = await providers.active({ siteId: 's' });
  assert.equal(disabled.providerId, null);
  assert.equal(disabled.adapter, undefined);
  await assert.rejects(writeService.applyModeration(request), { message: 'No stored comments provider is active. Select built-in first.' });
  await assert.rejects(writeService.purge({ workspaceId: 'other', id: 'c', actorPrincipalId: 'owner', note: null }), { message: 'Comments site mismatch' });
  assert.deepEqual(await writeService.purge({ workspaceId: 's', id: 'c', actorPrincipalId: 'owner', note: null }), { ok: true });
  assert.deepEqual(f.calls.purge, { workspaceId: 's', id: 'c', actorPrincipalId: 'owner', note: null });
});
