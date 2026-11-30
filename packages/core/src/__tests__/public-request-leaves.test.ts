import { expect, it } from 'vitest';
import { redactSecrets, SECRET_SHAPE_PATTERNS } from '../redaction.js';
import { SECRET_SHAPE_PATTERNS as ownedPatterns } from '../secret-shapes.js';
import { ToolInputError } from '../tool-input-errors.js';
import { requireInputRecord } from '../registration-kit.js';
import { ForbiddenError, requireToolPermission } from '../tool-permissions.js';

it('shares the canonical patterns and redacts exact provider secrets through the leaf entry', () => {
  expect(SECRET_SHAPE_PATTERNS).toBe(ownedPatterns);
  expect(redactSecrets({ input: 'provider refused private-value at request-42' }, {
    exactSecrets: ['private-value'],
  })).toBe('provider refused [REDACTED:exact_secret] at request-42');
});

it('keeps input errors identical across registration helpers and the error leaf', () => {
  expect(() => requireInputRecord({ input: [] })).toThrow(ToolInputError);
  expect(() => requireInputRecord({ input: [] })).toThrow('input must be an object');
  const input = { title: 'Careers' };
  expect(requireInputRecord({ input })).toBe(input);
});

it('preserves permission denial through an injected authorizer without loading CMS commands', async () => {
  const requests: unknown[] = [];
  const result = requireToolPermission({
    workspaceId: 'site', principalId: 'visitor', permission: 'content.write',
    authorize: async (required, optional) => {
      requests.push({ ...required, ...optional });
      return { allowed: false, reason: 'no_grant' };
    },
  }, { entityType: 'post', entityId: 'careers' });
  await expect(result).rejects.toBeInstanceOf(ForbiddenError);
  await expect(result).rejects.toMatchObject({ permission: 'content.write', reason: 'no_grant' });
  expect(requests).toEqual([{
    workspaceId: 'site', principalId: 'visitor', permission: 'content.write',
    entityType: 'post', entityId: 'careers',
  }]);
});
