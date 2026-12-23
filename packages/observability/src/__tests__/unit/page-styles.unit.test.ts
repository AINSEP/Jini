import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const css = readFileSync(new URL('../../react/styles.css', import.meta.url), 'utf8');

describe('observability page styles', () => {
  it('fixes no colour and reads only the theme tokens', () => {
    expect(css).not.toMatch(/#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?|oklch|oklab|lab|lch)\(/i);
    const read = [...css.matchAll(/var\(\s*(--[a-z0-9-]+)/gi)].map(match => match[1]!);
    expect(read.length).toBeGreaterThan(0);
    expect(read.filter(name => !name.startsWith('--jini-'))).toEqual([]);
  });
});
