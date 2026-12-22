import { ScopeContext, type MembersScope } from './MembersScope.hooks.js';
export { useMembersScope } from './MembersScope.hooks.js';
export type { MembersScope, MembersPageProps } from './MembersScope.hooks.js';
import { createElement } from 'react';
import { recoverableLazy } from './RecoverableLazy.hooks.js';
import type { ReactNode } from 'react';
import type { AdminInstance } from '@jini-ai/core/contracts/admin-module';
import { membersModule } from '../../members.module.js';
/** Descriptor identity must be the exact enriched object supplied to createAdmin. */
export function createMembersBinding({ module }: { module: typeof membersModule }, _optional: Record<string, never> = {}) {
  const pages = { members: { Page: recoverableLazy({ load: () => import('../pages/MembersPage.js'), title: 'The Members page could not open.' }), tabs: { members: recoverableLazy({ load: () => import('../tabs/MembersTab.js'), title: 'The Members tab could not open.' }) } } };
  function Provider({ admin, children }: { admin: AdminInstance; children: ReactNode }, _optional: Record<string, never> = {}) {
    const ports = admin.scope({ module });
    const description = admin.describe().pages.find(p => p.id === 'members.members');
    const value: MembersScope = { api: ports.membersApi, permissions: description?.grants ?? [] };
    return createElement(ScopeContext.Provider, { value }, children);
  }
  return { pages, Provider };
}
