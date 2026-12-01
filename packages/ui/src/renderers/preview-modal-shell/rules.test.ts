import { describe, expect, it } from 'vitest';
import {
  findActiveView,
  resolveInitialViewId,
} from './rules.js';

describe('resolveInitialViewId', () => {
  const views = [{ id: 'a' }, { id: 'b' }];

  it('uses initialViewId when it names a real view', () => {
    expect(resolveInitialViewId({ views, initialViewId: 'b' })).toBe('b');
  });

  it('falls back to the first view when initialViewId names nothing', () => {
    expect(resolveInitialViewId({ views, initialViewId: 'missing' })).toBe('a');
  });

  it('falls back to the first view when initialViewId is omitted', () => {
    expect(resolveInitialViewId({ views, initialViewId: undefined })).toBe('a');
  });

  it('returns an empty string when there are no views at all', () => {
    expect(resolveInitialViewId({ views: [], initialViewId: 'anything' })).toBe('');
    expect(resolveInitialViewId({ views: [], initialViewId: undefined })).toBe('');
  });
});

describe('findActiveView', () => {
  const views = [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }];

  it('finds the matching view by id', () => {
    expect(findActiveView({ views, activeId: 'b' })).toEqual({ id: 'b', label: 'B' });
  });

  it('falls back to the first view when activeId matches nothing', () => {
    expect(findActiveView({ views, activeId: 'missing' })).toEqual({ id: 'a', label: 'A' });
  });

  it('returns undefined when there are no views', () => {
    expect(findActiveView({ views: [], activeId: 'a' })).toBeUndefined();
  });
});
