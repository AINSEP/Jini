import { errorGroupFacts } from '@jini-ai/core/errors/group';
import { describe, expect, it } from 'vitest';
import { exportedGroupId, groupIdOf, type ExportErrorText } from '../export/error-text.js';

const text: ExportErrorText = { saved: () => true, exactSecrets: [] };
const error = Object.assign(new Error('could not save the draft'), { code: 'E_DISK' });

/** The saved copy is grouped by the facts the store reads, which include a code the caller supplies. */
const savedGroupId = (code?: string) => groupIdOf(errorGroupFacts({ error, operation: 'draft.save', code }, { exactSecrets: [] }));

describe('exportedGroupId', () => {
  it('is the saved group id without a code from the caller', () => {
    expect(exportedGroupId(text, { error, operation: 'draft.save' })).toBe(savedGroupId());
  });

  it('is the saved group id with a code from the caller', () => {
    expect(exportedGroupId(text, { error, operation: 'draft.save', code: 'E_CALLER' })).toBe(savedGroupId('E_CALLER'));
  });
});
