import { describe, expect, it, vi } from 'vitest';
import { answersKnownFree, isKnownFreeCall, type KnownFreeCall } from '../known-free-call.js';

const call = { toolName: 'generate_image', args: { quoteOnly: true }, connectionId: 'service' };

describe('isKnownFreeCall', () => {
  it('is true only when the host predicate answers exactly true', () => {
    const predicate = vi.fn<KnownFreeCall>(() => true);
    expect(isKnownFreeCall({ predicate, call })).toBe(true);
    expect(predicate).toHaveBeenCalledWith(call);
  });

  it('is false with no predicate', () => {
    expect(isKnownFreeCall({ predicate: undefined, call })).toBe(false);
  });

  it.each([false, undefined, null, 1, 'true', {}, Promise.resolve(true)])('is false when the predicate returns %s', answer => {
    expect(isKnownFreeCall({ predicate: (() => answer) as unknown as KnownFreeCall, call })).toBe(false);
  });

  it('is false when the predicate throws', () => {
    expect(isKnownFreeCall({ predicate: () => { throw new Error('boom'); }, call })).toBe(false);
  });

  it('handles the rejection of an async predicate', async () => {
    const rejected = Promise.reject(new Error('boom'));
    const handled = vi.spyOn(rejected, 'catch');
    expect(answersKnownFree(() => rejected)).toBe(false);
    expect(handled).toHaveBeenCalledOnce();
  });

  it('gives the predicate a copy of the input', () => {
    const args = { nested: { amount: 1 } };
    isKnownFreeCall({ predicate: given => { (given.args['nested'] as { amount: number }).amount = 9; return true; }, call: { ...call, args } });
    expect(args.nested.amount).toBe(1);
  });

  it('is false when the input cannot be copied', () => {
    expect(isKnownFreeCall({ predicate: () => true, call: { ...call, args: { run: () => {} } } })).toBe(false);
  });
});
