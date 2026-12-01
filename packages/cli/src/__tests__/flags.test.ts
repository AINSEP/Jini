import { describe, expect, it } from 'vitest';
import { parseFlags, positionalArgs } from '../flags.js';

describe('parseFlags', () => {
  it('rejects undeclared flags when options are omitted', () => {
    const parse = () => parseFlags({ argv: ['--name=cards'] });

    expect(parse).toThrowError(Error);
    expect(parse).toThrowError(/^unknown flag: --name\. Run with --help for the list of accepted flags\.$/);
  });

  it('parses --flag=value', () => {
    expect(parseFlags({ argv: ['--name=cards'] }, { string: new Set(['name']) })).toEqual({ name: 'cards' });
  });

  it('parses --flag value', () => {
    expect(parseFlags({ argv: ['--name', 'cards'] }, { string: new Set(['name']) })).toEqual({ name: 'cards' });
  });

  it('throws when a required string flag has no following value', () => {
    expect(() => parseFlags({ argv: ['--name'] }, { string: new Set(['name']) })).toThrow('flag --name requires a value');
  });

  it('throws on an unrecognized flag when the string set is given', () => {
    expect(() => parseFlags({ argv: ['--bogus'] }, { string: new Set(['name']) })).toThrow('unknown flag: --bogus');
  });

  it('skips non-"--"-prefixed tokens (positionals)', () => {
    expect(parseFlags({ argv: ['foo', '--name', 'cards'] }, { string: new Set(['name']) })).toEqual({ name: 'cards' });
  });

  it('handles multiple flags and repeated keys (last wins)', () => {
    expect(
      parseFlags({ argv: ['--name', 'a', '--name', 'b'] }, { string: new Set(['name']) }),
    ).toEqual({ name: 'b' });
  });
});

describe('positionalArgs', () => {
  it('collects non-flag tokens', () => {
    expect(positionalArgs({ argv: ['foo', 'bar'] })).toEqual(['foo', 'bar']);
  });

  it('skips a known string flag and its value', () => {
    expect(positionalArgs({ argv: ['--project', 'p1', 'foo'] }, { string: new Set(['project']) })).toEqual(['foo']);
  });

  it('does not skip a value for an unknown flag (only consumes the flag token itself)', () => {
    expect(positionalArgs({ argv: ['--other', 'p1', 'foo'] })).toEqual(['p1', 'foo']);
  });

  it('does not double-skip an inline --flag=value token', () => {
    expect(positionalArgs({ argv: ['--project=p1', 'foo'] }, { string: new Set(['project']) })).toEqual(['foo']);
  });

  it('treats "--" as an ordinary flag-prefixed token under the default positional rules', () => {
    expect(positionalArgs({ argv: ['a', '--', 'b'] })).toEqual(['a', 'b']);
  });
});
