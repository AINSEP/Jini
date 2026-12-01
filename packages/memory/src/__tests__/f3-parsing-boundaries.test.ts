/**
 * Stryker L5 (2026-10-25) parsing gaps in memory: frontmatter regex anchors / CRLF / padding and
 * the per-field trim and rendering's single-line sanitizing. Inline expected values.
 */
import { describe, expect, it } from 'vitest';
import { parseEntryFrontmatter, renderEntryFrontmatter } from '../entry-frontmatter.js';

const EMPTY = { name: '', description: '', type: '' };

describe('parseEntryFrontmatter', () => {
  it.each([
    ['LF', '---\nname: A\ndescription: B\ntype: user\n---\nbody', { name: 'A', description: 'B', type: 'user' }, 'body'],
    ['CRLF', '---\r\nname: A\r\ndescription: B\r\ntype: user\r\n---\r\nbody', { name: 'A', description: 'B', type: 'user' }, 'body'],
    ['padded values are trimmed', '---\nname:   A  \ndescription:\tB \ntype:  user \n---\nbody', { name: 'A', description: 'B', type: 'user' }, 'body'],
    ['no newline after the closing fence', '---\nname: A\n---body', { name: 'A', description: '', type: '' }, 'body'],
    ['unknown keys and indented keys ignored', '---\nname: A\n  type: x\ntitle: T\nxname: Z\n---\n', { name: 'A', description: '', type: '' }, ''],
    ['no space after the colon', '---\nname:A\ntype:user\n---\n', { name: 'A', description: '', type: 'user' }, ''],
    ['value containing a colon', '---\ndescription: a: b\n---\n', { name: '', description: 'a: b', type: '' }, ''],
  ])('%s', (_label, raw, data, body) => {
    expect(parseEntryFrontmatter({ raw })).toEqual({ data, body });
  });

  it.each([
    ['leading junk before the fence', 'x---\nname: A\n---\nbody'],
    ['no closing fence', '---\nname: A\nbody'],
    ['empty input', ''],
  ])('%s → empty fields and the raw text as body', (_label, raw) => {
    expect(parseEntryFrontmatter({ raw })).toEqual({ data: EMPTY, body: raw });
  });

  it('render collapses LF and CRLF in every field', () => {
    expect(renderEntryFrontmatter({ fields: { name: 'a\nb', description: 'c\nd', type: 'e\nf' }, body: '' })).toBe('---\nname: a b\ndescription: c d\ntype: e f\n---\n\n\n');
  });

  it('render → parse round-trips, collapsing newlines in fields and leading body whitespace', () => {
    const raw = renderEntryFrontmatter({ fields: { name: ' A\nB ', description: 'x\r\ny', type: ' user ' }, body: '\n\n  hello\n' });
    // UPDATED (6cb5190b8): a body that already ends in a newline keeps it instead of gaining another.
    expect(raw).toBe('---\nname: A B\ndescription: x y\ntype: user\n---\n\nhello\n');
    expect(parseEntryFrontmatter({ raw })).toEqual({ data: { name: 'A B', description: 'x y', type: 'user' }, body: '\nhello\n' });
  });
});
