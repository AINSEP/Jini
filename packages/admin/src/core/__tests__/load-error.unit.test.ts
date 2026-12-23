import { describe, expect, it } from 'vitest';
import { AdminApiError } from '@jini-ai/core/admin-runtime';
import { describeLoadError } from '../load-error.js';

describe('describeLoadError', () => {
  it("keeps a request error's words and code, and shows the fallback for anything else", () => {
    expect(describeLoadError({ e: new AdminApiError({ status: 503, message: 'The store is offline' }, { code: 'STORE_OFFLINE' }), fallback: 'failed to load' })).toBe('The store is offline (STORE_OFFLINE)');
    expect(describeLoadError({ e: 'boom', fallback: 'failed to load' })).toBe('failed to load');
  });
});
