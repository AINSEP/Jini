import { expect, it } from 'vitest';
import { toolMetadata } from '../permanent-delete.js';

it.each([
  'comments_purge_comment', 'custom_credential_delete', 'deployment_delete_provider_credential',
  'external_mcp_delete', 'identity_user_delete', 'media_purge_asset',
  'source_control_delete_credential', 'trash_empty', 'trash_purge_item',
] as const)('declares %s as exchange-only to direct metadata consumers', toolId => {
  expect(toolMetadata[toolId].mcpUi?.exchangeOnly).toBe(true);
});
