import { expect, it } from 'vitest';
import * as admin from '../index.js';
import { RolesApiError } from '../ports.js';

// `@jini-ai/user-management/admin` is a published entry; hosts compose from exactly these runtime
// names, so this pins the retained public surface.
it('exposes the admin modules, controllers, rules, messages and error types at runtime', () => {
  expect(Object.keys(admin).sort()).toEqual([
    'PeopleApiError', 'RolesApiError', 'authApiToken', 'authMessagesEn', 'authModule',
    'createAuthController', 'createMembersController',
    'describePeopleError', 'grantLabel', 'hasAdminGrant',
    'membersApiToken', 'membersMessagesEn', 'membersModule',
    'userActionAllowed',
  ].sort());
  expect(admin.RolesApiError).toBe(RolesApiError);
});
