import { expect, it } from 'vitest';
import { projectToolMetadata } from '../../tool-metadata.js';
import { toolMetadata, ROUTINE_TOOL_IDS } from '../routines.js';

it('runs routine edits directly and only accepts card responses for deletion', () => {
  expect([...ROUTINE_TOOL_IDS]).toEqual(['routine_list', 'routine_create', 'routine_set_enabled', 'routine_delete']);
  const projected = projectToolMetadata({ domains: [{ domain: 'routines', tools: toolMetadata }] });
  expect(projected.approvals.routine_create).toEqual({ class: 'edit', confirmation: 'direct' });
  expect(projected.approvals.routine_set_enabled).toEqual({ class: 'edit', confirmation: 'direct' });
  expect([...projected.redeemableIds]).toEqual(['routine_delete']);
  expect([...projected.exchangeOnlyIds]).toEqual(['routine_delete']);
});
