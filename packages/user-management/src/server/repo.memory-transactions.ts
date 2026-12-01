import { AsyncLocalStorage } from 'node:async_hooks';
import type { IdentityRepos, IdentityTransactionPort } from '@jini-ai/core/contracts/site/user-management';
import { InMemoryIdentityRows } from './repo.memory.js';

/**
 * Wrap a complete memory repository bag with one serialization queue and rollback snapshots.
 * Use only the returned repositories after binding: retained raw handles bypass isolation.
 * Every ordinary read/write also joins the queue, so an assignment outside a service cannot
 * race a guarded delete and readers cannot observe uncommitted changes. This is a dev/test
 * adapter; durable hosts supply their own transaction port over their own storage connection.
 */
export function createTransactionalInMemoryIdentityRepos(required: {
  repos: Omit<IdentityRepos, "transactions"> & { transactions?: IdentityTransactionPort };
}): IdentityRepos & { transactions: IdentityTransactionPort } {
  if (required.repos.transactions) throw new Error('identity repositories are already bound to a transaction port');
  const context = new AsyncLocalStorage<{ active: boolean }>();
  let tail = Promise.resolve();

  const stores = Object.entries(required.repos).filter(([key]) => key !== 'transactions').map(([, repo]) => {
    if (!(repo instanceof InMemoryIdentityRows)) {
      throw new Error('memory transactions require in-memory identity repositories');
    }
    return repo;
  });

  /** Preserve queue progress after rejection; descendants of a completed body cannot bypass it. */
  const exclusive = createIdentityQueue(context, { get tail() { return tail; }, set tail(value: Promise<void>) { tail = value; } });


  const transactions: IdentityTransactionPort = {
    run: ({ execute }) => exclusive(async () => {
      // Every store was checked to be InMemoryIdentityRows when the bag was bound above.
      const snapshots = stores.map(snapshot);
      try {
        return await execute();
      } catch (error) {
        for (const snapshot of snapshots) snapshot.restore();
        throw error;
      }
    }),
  };
  function queuedMember(member: (...args: unknown[]) => unknown, target: object) {
    return (...args: unknown[]) => exclusive(async () => {
      // Detach inputs/outputs so a row reference outside the queue cannot mutate stored state.
      const result = await Reflect.apply(member, target, structuredClone(args));
      return structuredClone(result);
    });
  }
  function wrap<T extends object>(repo: T): T {
    return new Proxy(repo, {
      get(target, property, receiver) {
        const member = Reflect.get(target, property, receiver);
        if (typeof member !== 'function') return member;
        return queuedMember(member as (...args: unknown[]) => unknown, target);
      },
    });
  }
  const repos = {
    principals: wrap(required.repos.principals), users: wrap(required.repos.users),
    sessions: wrap(required.repos.sessions), roles: wrap(required.repos.roles),
    policies: wrap(required.repos.policies), policyPermissions: wrap(required.repos.policyPermissions),
    rolePolicies: wrap(required.repos.rolePolicies), principalRoles: wrap(required.repos.principalRoles),
    principalPolicies: wrap(required.repos.principalPolicies),
  };
  return { ...repos, transactions };
}

function snapshot(repo: InMemoryIdentityRows<unknown>) {
  const rows = repo.snapshotRows({});
  return { restore: () => repo.restoreRows({ rows }) };
}

function createIdentityQueue(context: AsyncLocalStorage<{ active: boolean }>, queue: { tail: Promise<void> }) {
  async function exclusive<T>(execute: () => Promise<T>): Promise<T> {
    if (context.getStore()?.active) return execute();
    const previous = queue.tail;
    let release!: () => void;
    queue.tail = new Promise<void>(resolve => { release = resolve; });
    await previous;
    const scope = { active: true };
    try {
      return await context.run(scope, execute);
    } finally {
      scope.active = false;
      release();
    }
  }
  return exclusive;
}
