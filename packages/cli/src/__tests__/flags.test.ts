import { describe, expect, it } from 'vitest';
import { coerceCliValue, parseFlags, parsePortValue, positionalArgs } from '../flags.js';

describe('parseFlags', () => {
  it('parses a boolean flag', () => {
    expect(parseFlags({ argv: ['--json'] }, { boolean: new Set(['json']) })).toEqual({ json: true });
  });

  it('accepts an inline flag without declarations and rejects it against declared flags', () => {
    expect(parseFlags({ argv: ['--name=cards'] })).toEqual({ name: 'cards' });
    const parse = () => parseFlags({ argv: ['--name=cards'] }, { boolean: new Set(['json']) });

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

  it('throws on an unrecognized flag when string/boolean sets are non-empty', () => {
    expect(() => parseFlags({ argv: ['--bogus'] }, { string: new Set(['name']) })).toThrow('unknown flag: --bogus');
  });

  it('accepts any flag when no string/boolean sets are given, consuming a non-flag next token as the value', () => {
    expect(parseFlags({ argv: ['--name', 'cards'] })).toEqual({ name: 'cards' });
  });

  it('accepts any flag when no sets are given, treating a flag-like or missing next token as boolean true', () => {
    expect(parseFlags({ argv: ['--flag', '--other'] })).toEqual({ flag: true, other: true });
    expect(parseFlags({ argv: ['--flag'] })).toEqual({ flag: true });
  });

  it('skips non-"--"-prefixed tokens (positionals)', () => {
    expect(parseFlags({ argv: ['foo', '--json'] }, { boolean: new Set(['json']) })).toEqual({ json: true });
  });

  it('a boolean-declared flag never consumes the next token even via the heuristic path', () => {
    expect(parseFlags({ argv: ['--json', 'value'] }, { boolean: new Set(['json']) })).toEqual({ json: true });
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

  it('stops flag-skipping at "--" when stopAtDoubleDash is set, collecting the rest verbatim', () => {
    expect(
      positionalArgs({ argv: ['--project', 'p1', '--', '--not-a-flag', 'x'] }, {
        string: new Set(['project']),
        stopAtDoubleDash: true,
      }),
    ).toEqual(['--not-a-flag', 'x']);
  });

  it('treats "--" as an ordinary flag-prefixed token when stopAtDoubleDash is not set', () => {
    expect(positionalArgs({ argv: ['a', '--', 'b'] })).toEqual(['a', 'b']);
  });
});

describe('coerceCliValue', () => {
  it('coerces "true" and "false" to booleans', () => {
    expect(coerceCliValue({ raw: 'true' })).toBe(true);
    expect(coerceCliValue({ raw: 'false' })).toBe(false);
  });

  it('coerces an integer literal to a number', () => {
    expect(coerceCliValue({ raw: '42' })).toBe(42);
  });

  it('coerces a negative decimal literal to a number', () => {
    expect(coerceCliValue({ raw: '-3.5' })).toBe(-3.5);
  });

  it('leaves a non-numeric, non-boolean string unchanged', () => {
    expect(coerceCliValue({ raw: 'abc' })).toBe('abc');
  });

  it('leaves a partially-numeric string unchanged (the whole value must match)', () => {
    expect(coerceCliValue({ raw: '12abc' })).toBe('12abc');
  });

  it('leaves an empty string unchanged', () => {
    expect(coerceCliValue({ raw: '' })).toBe('');
  });
});

describe('parsePortValue', () => {
  const invalid = (detail: { reason: string; raw: string | number; value?: number }) => new Error(JSON.stringify(detail));

  it('rejects "08a" as not-integer', () => {
    expect(() => parsePortValue({ raw: '08a' }, { invalid })).toThrow('"reason":"not-integer"');
  });

  it('rejects 0 and 65536 as out-of-range', () => {
    expect(() => parsePortValue({ raw: 0 }, { invalid })).toThrow('"reason":"out-of-range","raw":0,"value":0');
    expect(() => parsePortValue({ raw: '65536' }, { invalid })).toThrow('"value":65536');
  });

  it('accepts " 3000 "', () => {
    expect(parsePortValue({ raw: ' 3000 ' }, { invalid })).toBe(3000);
  });
});
