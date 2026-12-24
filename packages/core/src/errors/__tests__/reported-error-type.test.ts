import { describe, expect, it } from 'vitest';
import { errorGroupFacts, reportedErrorType } from '../error-group.js';

class QuotaError extends Error { override name = 'QuotaError'; }
const made = 'ab12cd34ef56gh78ij90';

describe('reportedErrorType', () => {
  it.each([
    { name: 'a safe label wins', error: new Error('x'), label: 'TypeError', type: 'TypeError' },
    { name: 'a label that is not a name is passed over', error: new QuotaError('x'), label: 'Error(SQLITE_FULL)', type: 'QuotaError' },
    { name: 'the own name of a subclass wins over its built-in label', error: Object.assign(new TypeError('x'), { name: 'PlanError' }), label: 'TypeError', type: 'PlanError' },
    { name: 'a built-in label stands when the own name looks like a key', error: Object.assign(new RangeError('x'), { name: made }), label: 'RangeError', type: 'RangeError' },
    { name: 'the own name is used', error: new QuotaError('x'), label: undefined, type: 'QuotaError' },
    { name: 'a name that looks like a key is left out', error: Object.assign(new TypeError('x'), { name: made }), label: undefined, type: 'TypeError' },
    { name: 'a value that is not an error', error: 'down', label: undefined, type: 'string' },
  ])('$name', ({ error, label, type }) => {
    expect(reportedErrorType({ error }, { label })).toBe(type);
  });

  it('is what the saved facts read', () => {
    const facts = errorGroupFacts({ error: new QuotaError('x'), operation: 'site.export', label: 'TypeError' }, { exactSecrets: [] });
    expect(facts.type).toBe('TypeError');
  });
});
