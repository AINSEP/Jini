import { plan, confirm, execute, ForbiddenError, PlanStaleError, type GatewayDeps, type GatedMutationHooks } from './gateway.js';
import type { PrincipalKind } from './ports.js';
import type { ApprovalPrecondition } from '../approval-precondition.js';

type Pad = Record<string, never>;
export interface PageProposal { kind: 'page'; parentId: string; slug: string; title: string }
export interface PageSidebarState {
  /** Whole-sidebar revision for readers. Approval binds only the target parent's children revision. */
  revision: string;
  parents: readonly { id: string; label: string; revision: string }[];
  pages: readonly { parentId: string; slug: string }[];
}
export interface PageProposalDetails {
  proposal: PageProposal;
  expectedRevision: string;
  precondition: ApprovalPrecondition;
  preview: { parentLabel: string; title: string; slug: string };
}
export interface PageApprovalReceipt {
  kind: 'page-approval'; userId: string; scopeId: string; planHash: string; approvedAt: string;
}
export interface PageProposalPorts {
  scopeId: string;
  gateway: GatewayDeps;
  readState(required: { scopeId: string }, optional?: Pad): Promise<PageSidebarState>;
  resolveActorClassIdentity: GatedMutationHooks<unknown, unknown>['resolveActorClassIdentity'];
  /** Atomically enforce expectedRevision and parent/slug uniqueness, then persist page + receipt.
   * Compare the target parent's children revision using the captured precondition token in that transaction.
   * Return an opaque undo handle bound to this exact write. Host undo must check current authority
   * and version before reverting, and must use its existing mutation/undo path. */
  apply(required: { scopeId: string; details: PageProposalDetails; receipt: PageApprovalReceipt }, optional?: Pad): Promise<{ pageId: string; undoId: string }>;
  /** Use the existing host undo path; reject an unknown, cross-scope or subsequently edited write. */
  undo(required: { scopeId: string; principalId: string; undoId: string }, optional?: Pad): Promise<{ undone: true }>;
}
type Actor = { principalId: string; principalKind: PrincipalKind };

function validateProposal({ proposal, state }: { proposal: PageProposal; state: PageSidebarState }, _optional: Pad = {}): PageProposalDetails {
  if (proposal.kind !== 'page' || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(proposal.slug) ||
    proposal.slug.length > 100 || !proposal.title.trim() || proposal.title.length > 200) throw new Error('Invalid page proposal.');
  const parent = state.parents.find(item => item.id === proposal.parentId);
  if (!parent) throw new Error('Page parent is not allowed.');
  if (state.pages.some(page => page.parentId === proposal.parentId && page.slug === proposal.slug)) throw new Error('Page slug already exists.');
  return { proposal: { kind: 'page', parentId: proposal.parentId, slug: proposal.slug, title: proposal.title }, expectedRevision: parent.revision,
    precondition: { resourceKey: `page-parent:${proposal.parentId}`, targetId: proposal.slug, token: parent.revision },
    preview: { parentLabel: parent.label, title: proposal.title, slug: proposal.slug } };
}

function proposalHooks({ ports, proposal, receipt }: { ports: PageProposalPorts; proposal: PageProposal; receipt?: PageApprovalReceipt }, _optional: Pad = {}) {
  const hooks: GatedMutationHooks<PageProposalDetails, { pageId: string; undoId: string; receipt: PageApprovalReceipt }> = {
    domain: 'page-proposal', scopeId: ports.scopeId, readPermission: 'pages.read', mutatePermission: 'pages.create',
    resolveActorClassIdentity: ports.resolveActorClassIdentity,
    computePlan: async () => {
      const state = await ports.readState({ scopeId: ports.scopeId });
      const details = validateProposal({ proposal, state });
      // An exact canonical fingerprint binds approval to scope, input AND the sidebar revision.
      // For a create this is the target parent's children revision, so unrelated writes do not stale the plan.
      return { planHash: JSON.stringify(['page-proposal', ports.scopeId, details]), details };
    },
    executeMutation: async ({ details }) => {
      if (!receipt) throw new Error('User approval receipt required.');
      const result = await ports.apply({ scopeId: ports.scopeId, details, receipt });
      return { ...result, receipt };
    },
  };
  return hooks;
}

async function undoPage({ ports, args }: { ports: PageProposalPorts; args: Actor & { undoId: string } }, _optional: Pad = {}) {
  if (args.principalKind !== 'user') throw new ForbiddenError({ message: 'A local user must undo this page.', reasonCode: 'USER_REQUIRED' });
  const allowed = await ports.gateway.authorize({ principalId: args.principalId, workspaceId: ports.scopeId, permission: 'pages.create' });
  if (!allowed.allowed) throw new ForbiddenError({ message: 'Page undo is not authorized.', reasonCode: 'NOT_AUTHORIZED' });
  return ports.undo({ scopeId: ports.scopeId, principalId: args.principalId, undoId: args.undoId });
}

/** Typed page planning over the existing approval gateway; no alternative token or execution path.
 * Only expose propose to agents. approve belongs to the host's authenticated local user callback.
 * Store and authorization ports are trusted host dependencies, never agent inputs. */
export function createPageProposals(ports: PageProposalPorts, _optional: Pad = {}) {
  return {
    async propose(args: Actor & { proposal: PageProposal }, _options: Pad = {}) {
      const hooks = proposalHooks({ ports, proposal: structuredClone(args.proposal) });
      const result = await plan({ ...args, deps: ports.gateway, hooks });
      return { ...result, details: result.details as PageProposalDetails };
    },
    async approve(args: Actor & { proposal: PageProposal; planId: string; planHash: string }, _options: Pad = {}) {
      if (args.principalKind !== 'user') throw new ForbiddenError({ message: 'A local user must approve this page.', reasonCode: 'USER_REQUIRED' });
      const hooks = proposalHooks({ ports, proposal: structuredClone(args.proposal) });
      const current = await plan({ ...args, deps: ports.gateway, hooks });
      if (current.planHash !== args.planHash) throw new PlanStaleError({ message: 'Page proposal changed; review it again.' });
      return confirm({ ...args, deps: ports.gateway, hooks });
    },
    undo: (args: Actor & { undoId: string }, _options: Pad = {}) => undoPage({ ports, args }),
    async apply(args: Actor & { proposal: PageProposal; confirmationToken: string }, _options: Pad = {}) {
      const record = await ports.gateway.tokens.findByToken({ token: args.confirmationToken });
      if (!record) throw new Error('Page approval not found.');
      const receipt: PageApprovalReceipt = { kind: 'page-approval', userId: record.confirmerPrincipalId,
        scopeId: record.scopeId, planHash: record.planHash, approvedAt: record.createdAt };
      const hooks = proposalHooks({ ports, proposal: structuredClone(args.proposal), receipt });
      return execute({ ...args, deps: ports.gateway, hooks });
    },
  };
}
