import { describe, expect, it } from 'vitest';
import * as piRpcBarrel from '../index.js';

describe('pi-rpc/index barrel', () => {
  it('re-exports the Pi session entry point', () => {
    expect(typeof piRpcBarrel.attachPiRpcSession).toBe('function');
  });
});
