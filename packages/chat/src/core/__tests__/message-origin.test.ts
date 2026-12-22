import { describe, expect, it } from 'vitest';
import { draftOriginAfterWrite, joinMessageOrigins } from '../message-origin.js';

describe('message origin', () => {
  it("joins to 'composer' only when every part is", () => {
    expect(joinMessageOrigins({ origins: ['composer', 'composer'] })).toBe('composer');
    expect(joinMessageOrigins({ origins: ['composer', 'programmatic'] })).toBe('programmatic');
  });

  it("reads a missing origin, or no parts at all, as 'programmatic'", () => {
    expect(joinMessageOrigins({ origins: ['composer', undefined] })).toBe('programmatic');
    expect(joinMessageOrigins({ origins: [] })).toBe('programmatic');
  });

  it('forgets the draft origin once the composer is emptied', () => {
    expect(draftOriginAfterWrite({ next: '', written: 'programmatic' })).toBe('composer');
    expect(draftOriginAfterWrite({ next: 'x', written: 'programmatic' })).toBe('programmatic');
  });
});
