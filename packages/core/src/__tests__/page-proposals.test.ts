import { expect, it, vi } from 'vitest';
import { InMemoryTokenStore } from '../gated-mutations/token.js';
import { createPageProposals } from '../gated-mutations/page-proposals.js';

function fixture({ collision = false } = {}) {
  let revision = '1';
  let parentRevision = '1';
  const apply = vi.fn(async ({ details }: Parameters<import('../gated-mutations/page-proposals.js').PageProposalPorts['apply']>[0]) => {
    if (details.precondition.token !== parentRevision) throw new Error('The parent changed before the write.');
    return { pageId: 'page', undoId: 'undo' };
  });
  const undo = vi.fn(async () => ({ undone: true as const }));
  const tokens = new InMemoryTokenStore({});
  const pages = createPageProposals({ scopeId: 'workspace',
    gateway: { tokens, clock: { nowMs: () => Date.parse('2026-12-01T00:00:00Z') },
      idGen: { newId: () => 'id' }, generateToken: () => 'opaque', ttlSeconds: 60,
      authorize: async () => ({ allowed: true, reason: 'owner' }) },
    readState: async () => ({ revision, parents: [{ id: 'studio', label: 'Studio', revision: parentRevision }], pages: collision ? [{ parentId: 'studio', slug: 'ideas' }] : [] }),
    resolveActorClassIdentity: async ({ principalId }) => principalId, apply, undo });
  return { pages, apply, undo, tokens, change: () => { revision = '2'; parentRevision = '2'; },
    changeAnotherParent: () => { revision = '2'; } };
}
const proposal = { kind: 'page' as const, parentId: 'studio', slug: 'ideas', title: 'Ideas' };
const user = { principalId: 'owner', principalKind: 'user' };
it('previews the sidebar without writing and applies once with a user receipt and undo handle', async () => {
  const f = fixture();
  const plan = await f.pages.propose({ ...user, proposal });
  expect(plan.details.preview).toEqual({ parentLabel: 'Studio', title: 'Ideas', slug: 'ideas' });
  expect(f.apply).not.toHaveBeenCalled();
  const approval = await f.pages.approve({ ...user, proposal, planId: plan.planId, planHash: plan.planHash });
  const result = await f.pages.apply({ ...user, proposal, confirmationToken: approval.confirmationToken });
  expect(result).toMatchObject({ pageId: 'page', undoId: 'undo', receipt: {
    kind: 'page-approval', userId: 'owner', scopeId: 'workspace', planHash: plan.planHash,
    approvedAt: '2026-12-01T00:00:00.000Z' } });
  expect(f.apply).toHaveBeenCalledWith({ scopeId: 'workspace', details: plan.details, receipt: result.receipt });
  await expect(f.pages.apply({ ...user, proposal, confirmationToken: approval.confirmationToken })).rejects.toThrow();
  expect(f.apply).toHaveBeenCalledTimes(1);
});
it('rejects agents and API keys at local user approval', async () => {
  const f = fixture();
  for (const principalKind of ['agent', 'api_key']) {
    await expect(f.pages.approve({ ...user, principalKind, proposal, planId: 'id', planHash: 'hash' })).rejects.toThrow();
  }
  expect(f.apply).not.toHaveBeenCalled();
});
it('refuses disallowed parents and changed sidebar revisions', async () => {
  const f = fixture();
  await expect(f.pages.propose({ ...user, proposal: { ...proposal, parentId: 'other' } })).rejects.toThrow();
  const plan = await f.pages.propose({ ...user, proposal });
  const approval = await f.pages.approve({ ...user, proposal, planId: plan.planId, planHash: plan.planHash });
  f.change();
  await expect(f.pages.apply({ ...user, proposal, confirmationToken: approval.confirmationToken })).rejects.toThrow();
  expect(f.apply).not.toHaveBeenCalled();
});

it('applies after an unrelated sidebar write', async () => {
  const f = fixture();
  const plan = await f.pages.propose({ ...user, proposal });
  expect(plan.details.precondition).toEqual({ resourceKey: 'page-parent:studio', targetId: 'ideas', token: '1' });
  const approval = await f.pages.approve({ ...user, proposal, planId: plan.planId, planHash: plan.planHash });
  f.changeAnotherParent();
  await expect(f.pages.apply({ ...user, proposal, confirmationToken: approval.confirmationToken }))
    .resolves.toMatchObject({ pageId: 'page' });
});

it('passes the verified revision to the atomic write even if the parent changes during redemption', async () => {
  const f = fixture();
  const plan = await f.pages.propose({ ...user, proposal });
  const approval = await f.pages.approve({ ...user, proposal, planId: plan.planId, planHash: plan.planHash });
  const redeem = f.tokens.tryRedeem.bind(f.tokens);
  vi.spyOn(f.tokens, 'tryRedeem').mockImplementation(args => {
    f.change();
    return redeem(args);
  });
  await expect(f.pages.apply({ ...user, proposal, confirmationToken: approval.confirmationToken }))
    .rejects.toThrow('The parent changed before the write.');
  expect(f.apply).toHaveBeenCalledWith(expect.objectContaining({ details: plan.details }));
});

it('does not let a different user redeem the receipt or alter approved page content', async () => {
  const f = fixture();
  const plan = await f.pages.propose({ ...user, proposal });
  const approval = await f.pages.approve({ ...user, proposal, planId: plan.planId, planHash: plan.planHash });
  await expect(f.pages.apply({ ...user, principalId: 'other', proposal, confirmationToken: approval.confirmationToken })).rejects.toThrow();
  await expect(f.pages.apply({ ...user, proposal: { ...proposal, title: 'Changed' }, confirmationToken: approval.confirmationToken })).rejects.toThrow();
  expect(f.apply).not.toHaveBeenCalled();
});
it('routes an explicit user undo through the scoped host undo port', async () => {
  const f = fixture();
  await expect(f.pages.undo({ ...user, undoId: 'undo' })).resolves.toEqual({ undone: true });
  expect(f.undo).toHaveBeenCalledWith({ scopeId: 'workspace', principalId: 'owner', undoId: 'undo' });
  await expect(f.pages.undo({ ...user, principalKind: 'agent', undoId: 'undo' })).rejects.toThrow();
  expect(f.undo).toHaveBeenCalledTimes(1);
});

it('rejects colliding slugs before approval and rejects unsafe page names', async () => {
  const f = fixture({ collision: true });
  await expect(f.pages.propose({ ...user, proposal })).rejects.toThrow('Page slug already exists.');
  await expect(fixture().pages.propose({ ...user, proposal: { ...proposal, slug: '../ideas' } })).rejects.toThrow('Invalid page proposal.');
  expect(f.apply).not.toHaveBeenCalled();
});
