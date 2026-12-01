import { describe, expect, it } from 'vitest';
import { ACCENT_SWATCHES, DEFAULT_ACCENT_COLOR } from '../../../features/appearance/constants.js';
import {
  normalizeAccentColor,
  resolveAccentColor,
} from '../../../features/appearance/rules.js';

describe('normalizeAccentColor', () => {
  it('accepts a lowercase 6-digit hex color unchanged', () => {
    expect(normalizeAccentColor({ value: '#2563eb' })).toBe('#2563eb');
  });

  it('lowercases an uppercase hex color', () => {
    expect(normalizeAccentColor({ value: '#ABCDEF' })).toBe('#abcdef');
  });

  it('trims surrounding whitespace before validating', () => {
    expect(normalizeAccentColor({ value: '  #2563eb  ' })).toBe('#2563eb');
  });

  it('rejects non-string, malformed, and short-hex values', () => {
    expect(normalizeAccentColor({ value: undefined })).toBeNull();
    expect(normalizeAccentColor({ value: 123 })).toBeNull();
    expect(normalizeAccentColor({ value: '#abc' })).toBeNull();
    expect(normalizeAccentColor({ value: 'not-a-color' })).toBeNull();
  });
});

describe('resolveAccentColor', () => {
  it('falls back to the default when the input is invalid', () => {
    expect(resolveAccentColor({ value: 'nope' })).toBe(DEFAULT_ACCENT_COLOR);
  });

  it('passes through a valid color', () => {
    expect(resolveAccentColor({ value: '#ff0000' })).toBe('#ff0000');
  });
});

describe('ACCENT_SWATCHES', () => {
  it('leads with the default accent color', () => {
    expect(ACCENT_SWATCHES[0]).toBe(DEFAULT_ACCENT_COLOR);
  });
});
