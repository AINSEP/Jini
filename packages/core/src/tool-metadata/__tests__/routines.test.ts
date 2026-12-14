import { expect, it } from 'vitest';
import type { ToolApprovalPolicy } from '../../contracts/site/tool-metadata-approval-policy.js';
import { projectToolMetadata } from '../../tool-metadata.js';
import { toolMetadata, ROUTINE_TOOL_IDS } from '../routines.js';

it('runs routine edits directly and only accepts card responses for deletion', () => {
  expect([...ROUTINE_TOOL_IDS]).toEqual(['routine_list', 'routine_create', 'routine_set_enabled', 'routine_delete']);
  const projected = projectToolMetadata<ToolApprovalPolicy>({ domains: [{ domain: 'routines', tools: toolMetadata }] });
  expect(projected.approvals.routine_list).toEqual({ class: 'read', confirmation: 'direct' });
  expect(projected.approvals.routine_create).toEqual({ class: 'edit', confirmation: 'direct' });
  expect(projected.approvals.routine_set_enabled).toEqual({ class: 'edit', confirmation: 'direct' });
  expect([...projected.redeemableIds]).toEqual(['routine_delete']);
  expect([...projected.exchangeOnlyIds]).toEqual(['routine_delete']);
});
