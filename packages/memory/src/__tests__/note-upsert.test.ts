import { describe, expect, it } from 'vitest';
import { isValidUpsertInput } from '../note-upsert.js';

describe('isValidUpsertInput', () => {
  const isType = ({ type }: { type: unknown }): boolean => type === 'user';

  it('is true when name is non-empty and type is recognized', () => {
    expect(isValidUpsertInput({ ...{ name: 'Role', type: 'user' }, ...{ isType } })).toBe(true);
  });

  it('is false when name is empty', () => {
    expect(isValidUpsertInput({ ...{ name: '', type: 'user' }, ...{ isType } })).toBe(false);
  });

  it('is false when type is not recognized', () => {
    expect(isValidUpsertInput({ ...{ name: 'Role', type: 'bogus' }, ...{ isType } })).toBe(false);
  });
});

