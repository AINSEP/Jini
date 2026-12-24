import { expect, it } from 'vitest';
import { formFieldErrors, visibleFormEditorError } from '../rules.js';

it("shows the server's field errors and message from a host's own error class", () => {
  const createError = Object.assign(new Error('host wrapper'), {
    body: { error: 'slug is not valid', details: { fieldErrors: [{ field: 'slug', reason: 'is required' }] } },
  });
  expect(formFieldErrors({ error: createError })).toEqual({ slug: 'is required' });
  expect(visibleFormEditorError({
    updateError: null, createError, statusError: null, listError: null, hasForm: false,
    saveFallback: 'save failed', statusUpdateFallback: 'status update failed', loadFormFallback: 'failed to load form',
  })).toBe('slug is not valid');
});
