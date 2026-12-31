import { describe, expect, it } from 'vitest';
import { performance } from 'node:perf_hooks';

import { redactSecrets } from '../redact.js';

const SIZE = 64 * 1024;
const fill = (unit: string): string => unit.repeat(Math.ceil(SIZE / unit.length)).slice(0, SIZE);
// A tool result as the run log keeps it: JSON cut short, so every inner quote is escaped and none closes.
const cutJson = JSON.stringify({ text: '- link "Home" [ref=e1]\n'.repeat(SIZE / 20) }).slice(0, SIZE);
// Built at runtime; no credential literal enters the repository.
const key = ['sk', 'abcdefghijklmnopqrstuvwxyz0123'].join('-');

const fastest = (input: string): number => Math.min(...[1, 2, 3, 4, 5].map(() => {
  const start = performance.now();
  redactSecrets({ input }, { redactPii: false });
  return performance.now() - start;
}));

// A slow or busy machine slows both sizes alike, so this compares a shape with itself. Four times the
// length costs about 4 times as much when the scan is linear and about 16 times when it is quadratic.
const MAX_GROWTH = 10;
const growth = (scan: (input: string) => unknown, unit: string): number => {
  const [small, large] = [100_000, 400_000].map(size => unit.repeat(Math.ceil(size / unit.length)).slice(0, size)) as [string, string];
  // CPU time, not elapsed time: on a full machine only the longer run is sure to be interrupted.
  const time = (input: string): number => {
    const start = process.cpuUsage();
    scan(input);
    const { user, system } = process.cpuUsage(start);
    return user + system;
  };
  // Alternate the sizes so one slow stretch cannot fall on only one of them.
  const samples = [1, 2, 3, 4, 5].map(() => [time(small), time(large)] as const);
  return Math.min(...samples.map(([, took]) => took)) / Math.min(...samples.map(([took]) => took));
};

describe('@jini-ai/core — redact — cost on large text', () => {
  it.each(['"', '\\"'])('reads a wrapped string of many megabytes opened by %s', (quote) => {
    const input = `password=[${quote}${'x'.repeat(10_000_000)}${quote}]`;
    expect(redactSecrets({ input }, { redactPii: false }).length).toBeLessThan(100);
  }, 60_000);

  // Each pair has the same length and machine; only the hostile text has the shape that was
  // quadratic (hundreds of times its control). Linear scans stay within a few times of it.
  it.each([
    { name: 'escaped double quotes in cut-off JSON', hostile: cutJson, control: cutJson.replaceAll('\\"', '\\_') },
    { name: 'escaped single quotes', hostile: fill("\\' "), control: fill('\\_ ') },
    { name: 'key labels in one unbroken run', hostile: fill('key=a,'), control: fill('key=a ') },
  ])('costs about as much as plain text of the same length: $name', ({ hostile, control }) => {
    expect(fastest(hostile) / fastest(control)).toBeLessThan(25);
  });

  it.each([
    { name: 'a quote of the other kind after an unclosed one', input: `"cut \\" 'password: ' next`, expected: `"cut \\" '[REDACTED:labeled_secret]' next` },
    { name: 'the same with the kinds swapped', input: `'cut \\' "password: " next`, expected: `'cut \\' "[REDACTED:labeled_secret]" next` },
    { name: 'a quote after the line break that ended a failed read', input: '"cut \\" short \\\n "password: " next', expected: '"cut \\" short \\\n "[REDACTED:labeled_secret]" next' },
    { name: 'escaped quotes inside a closed value', input: `"say \\"hi\\" then password: " next`, expected: `"[REDACTED:labeled_secret]" next` },
    { name: 'an escaped backslash before the closing quote', input: `"ends in \\\\" "password: " next`, expected: `"ends in \\\\" "[REDACTED:labeled_secret]" next` },
    { name: 'an unclosed quoted password', input: `password="abc\\"def two words`, expected: `password="[REDACTED:labeled_secret]"` },
    { name: 'a key value followed by closing punctuation', input: `key=${key},}] tail`, expected: 'key=[REDACTED:labeled_secret] tail' },
  ])('masks $name', ({ input, expected }) => {
    expect(redactSecrets({ input }, { redactPii: false })).toBe(expected);
  });
});

describe('@jini-ai/core — redact — a quoted value inside brackets', () => {
  const made = 'abc123def456';
  const mask = '[REDACTED:labeled_secret]';
  const run = (input: string): string => redactSecrets({ input }, { redactPii: false });

  it.each([
    { input: `password={"${made}"} next`, expected: `password={"${mask}"} next` },
    { input: `password={'${made}'} next`, expected: `password={'${mask}'} next` },
    { input: `password=["${made}"] next`, expected: `password=["${mask}"] next` },
    { input: `password=("${made}") next`, expected: `password=("${mask}") next` },
    { input: `password={ "${made}" } next`, expected: `password={ "${mask}" } next` },
    { input: `password={"correct horse"} next`, expected: `password={"${mask}"} next` },
    { input: `password: ("correct horse") next`, expected: `password: ("${mask}") next` },
    { input: `apiKey={"${made}"} db_password={"correct horse"}`, expected: `apiKey={"${mask}"} db_password={"${mask}"}` },
    { input: `password={\\"correct horse\\"} next`, expected: `password={\\"${mask}\\"} next` },
    { input: `password={"correct horse\nnext line`, expected: `password={"${mask}"\nnext line` },
    { input: `token=["${made}","correct horse", 'third1'] next`, expected: `token=["${mask}","${mask}", '${mask}'] next` },
    { input: `token=["", "${made}"]`, expected: `token=["", "${mask}"]` },
    { input: `token=[\\"${made}\\",\\"correct horse\\"]`, expected: `token=[\\"${mask}\\",\\"${mask}\\"]` },
    { input: `/a?token=["${made}"]&x=1`, expected: `/a?token=["${mask}"]&x=1` },
    { input: `api-key={"${made}"} x-api-key={ "${made}" }`, expected: `api-key={"${mask}"} x-api-key={ "${mask}" }` },
    { input: `password={\n${' '.repeat(20)}"${made}"}`, expected: `password={\n${' '.repeat(20)}"${mask}"}` },
    {
      input: `token = [\n        "${made}",\n        "correct horse"\n]`,
      expected: `token = [\n        "${mask}",\n        "${mask}"\n]`,
    },
    {
      input: `{"token": [\n          "${made}",\n          "correct horse"]}`,
      expected: `{"token": [\n          "${mask}",\n          "${mask}"]}`,
    },
    {
      input: `token=["${made}"${' '.repeat(40)},${' '.repeat(40)}"correct horse"]`,
      expected: `token=["${mask}"${' '.repeat(40)},${' '.repeat(40)}"${mask}"]`,
    },
  ])('masks the strings and keeps the wrapping: $input', ({ input, expected }) => {
    expect(run(input)).toBe(expected);
    expect(run(expected)).toBe(expected);
  });

  // An object after the separator is not a wrapped value; it is read as it was before.
  it.each([
    { input: '{"password":{"type":"string"}}', expected: `{"password":${mask}` },
    { input: 'key={"row-1"}', expected: 'key={"row-1"}' },
    { input: 'token === "x"', expected: 'token === "x"' },
    { input: 'if (password == null)', expected: 'if (password == null)' },
  ])('reads $input as before', ({ input, expected }) => {
    expect(run(input)).toBe(expected);
  });

  it.each(['password={', 'password=[ [ [', '{ "', 'password={"', 'password=["a",', 'password={"a\\', ' ',
    `password=[${' '.repeat(64)}`, `", ${' '.repeat(64)}`])(
    'costs about as much as plain text as it grows, four times the length: %j', (unit) => {
      expect(growth(shape => redactSecrets({ input: shape }, { redactPii: false }), unit)).toBeLessThan(MAX_GROWTH);
    }, 60_000);
});

it('the growth measure fails a scan that is quadratic', () => {
  // Every 2,000th position reads on to the end of the text.
  const quadratic = (input: string): number => {
    let seen = 0;
    for (let start = 0; start < input.length; start += 2_000) {
      for (let at = start; at < input.length; at += 1) seen += input.charCodeAt(at);
    }
    return seen;
  };
  expect(growth(quadratic, 'password={')).toBeGreaterThan(MAX_GROWTH);
}, 60_000);
