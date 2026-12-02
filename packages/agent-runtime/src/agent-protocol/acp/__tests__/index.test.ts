import { describe, expect, it } from 'vitest';
import * as acpBarrel from '../index.js';

describe('acp/index barrel', () => {
  it('re-exports the ACP public surface', () => {
    expect(typeof acpBarrel.attachAcpSession).toBe('function');
  });
});
