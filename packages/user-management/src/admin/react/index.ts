import { needs } from '@jini-ai/ui-kit';
import { membersModule } from '../members.module.js';
import { authModule } from '../auth.module.js';
import { createMembersBinding } from './hooks/MembersBinding.hooks.js';
import { createAuthBinding } from './hooks/AuthBinding.hooks.js';
export const membersKitNeeds = needs({ id: 'identity.members', components: ['Button', 'Menu', 'Notice', 'Spinner', 'Badge', 'ConfirmDialog'] });
export const authKitNeeds = needs({ id: 'identity.auth', components: ['Button', 'TextField', 'Notice', 'Spinner'] });
export function members(_required: Record<string, never>, _optional: Record<string, never> = {}) {
  const module = { ...membersModule }; return Object.assign(module, { react: createMembersBinding({ module }), kitNeeds: membersKitNeeds });
}
export function auth(_required: Record<string, never>, _optional: Record<string, never> = {}) {
  const module = { ...authModule }; return Object.assign(module, { react: createAuthBinding({ module }), kitNeeds: authKitNeeds });
}
export type { MembersPageProps } from './hooks/MembersBinding.hooks.js';
export type { AuthPageProps } from './hooks/AuthBinding.hooks.js';
