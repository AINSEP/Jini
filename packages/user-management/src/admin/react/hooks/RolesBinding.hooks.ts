import { ScopeContext, type RolesScope } from './RolesScope.hooks.js';
export { useRolesScope } from './RolesScope.hooks.js';
export type { RolesScope, RolesTabProps, RolesPageProps } from './RolesScope.hooks.js';
import { createElement } from 'react';
import { recoverableLazy } from './RecoverableLazy.hooks.js';
import type { ReactNode } from 'react';
import type { AdminInstance } from '@jini-ai/core/contracts/admin-module';
import { rolesModule } from '../../roles.module.js';
/** A private scope binds only this module's declared ports. No admin React internals are needed. */
export function createRolesBinding({ module }: {
    module: typeof rolesModule;
}, _optional: Record<string, never> = {}) {
    const pages = { roles: { Page: recoverableLazy({ load: () => import('../pages/RolesPage.js'), title: 'The Roles page could not open.' }), tabs: {
                roles: recoverableLazy({ load: () => import('../tabs/RolesTab.js'), title: 'The Roles tab could not open.' }), policies: recoverableLazy({ load: () => import('../tabs/PoliciesTab.js'), title: 'The Policies tab could not open.' }),
            } } };
    function Provider({ admin, children }: {
        admin: AdminInstance;
        children: ReactNode;
    }, _optional: Record<string, never> = {}) {
        const ports = admin.scope({ module });
        const description = admin.describe().pages.find(p => p.id === 'roles.roles');
        const value: RolesScope = { api: ports.rolesApi, permissions: description?.grants ?? [] };
        return createElement(ScopeContext.Provider, { value }, children);
    }
    return { pages, Provider };
}
