import { expect, it } from 'vitest';
import { memoryText } from '../memory-i18n.js';

it('BUG J-B25: preserves literal copy when its key is not in the dictionary', () => {
  expect(memoryText({ locale: 'fr', key: 'toString' })).toBe('toString');
});
