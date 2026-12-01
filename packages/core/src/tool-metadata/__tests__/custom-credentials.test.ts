import { expect, it } from 'vitest';
import { toolMetadata } from '../custom-credentials.js';

it('credential_save directs missing-key setup to the reuse picker first', () => {
  expect(toolMetadata.credential_save.search.queries[0]).toBe(
    'Prefer credential_copy_from_project FIRST when a key might already exist in Shared Keys or on another site; its picker includes Enter a new key. Call credential_save directly only if credential_copy_from_project is unavailable. Never ask the person to create a token before showing the picker.',
  );
  expect(toolMetadata.credential_copy_from_project.search.queries).toContain(
    'Choose from Shared Keys or keys saved on other sites without copying a token.',
  );
  expect(toolMetadata.credential_copy_from_project.search.queries).toContain(
    'Choose a saved key first, or Enter a new key in the picker.',
  );
  expect(toolMetadata.credential_save.approval).toEqual({ class: 'edit', confirmation: 'direct', input: 'human-form' });
  expect(toolMetadata.credential_save.mcpUi).toEqual({ secretField: { secret: true } });
});
