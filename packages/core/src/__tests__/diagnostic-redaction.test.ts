import { expect, it } from 'vitest';
import { redactDiagnosticDetail } from '../redaction.js';

it('keeps short environment values inside words and masks standalone and embedded secrets', () => {
  expect(redactDiagnosticDetail(
    { input: 'HTTP 401 at line 12, relative var; pw9, beforelongsecretvalue42after' },
    { environmentValues: ['1', 'la', 'pw9', 'longsecretvalue42', undefined, ''] },
  )).toBe('HTTP 401 at line 12, relative var; [REDACTED:env], before[REDACTED:env]after');
});

it.each(['/private/a folder/thing', 'C:\\private\\a folder\\thing', '\\\\host\\private file', 'file:///secret/file'])(
  'hides an absolute path with and without surrounding quotes (%s)', path => {
    expect(redactDiagnosticDetail({ input: `Failed at "${path}" (missing)` })).toBe('Failed at [REDACTED:path] (missing)');
    expect(redactDiagnosticDetail({ input: `Failed at ${path}` })).toBe('Failed at [REDACTED:path]');
  },
);

it('masks bare opaque tokens and embedded keys', () => {
  expect(redactDiagnosticDetail({ input: 'run abcdefghijklmnopqrstuvwxyz012345 and prefixsk-abcdef' }))
    .toBe('run [REDACTED:token] and prefix[REDACTED:key]');
});

it('redacts multiline values before taking the first line and applying the cap', () => {
  const result = redactDiagnosticDetail(
    { input: 'Failed private\r\nvalue and context\nstack' },
    { environmentValues: ['private\r\nvalue'], maxLength: 22 },
  );
  expect(result).toBe('Failed [REDACTED:env] ');
});

it('masks a path immediately after punctuation without masking a diagnostic HTTP URL', () => {
  expect(redactDiagnosticDetail({ input: 'See https://example.test/help. open:/private/resource' }))
    .toBe('See https://example.test/help. open:[REDACTED:path]');
});

it('redacts an environment value echoed as a JSON string', () => {
  const value = 'private\r\nvalue';
  expect(redactDiagnosticDetail({ input: 'echo ' + JSON.stringify(value) }, { environmentValues: [value] }))
    .toBe('echo "[REDACTED:env]"');
});

it('masks embedded six- and seven-character exact secrets alongside environment values', () => {
  expect(redactDiagnosticDetail(
    { input: 'xqwertyy xqwertuyy (pw9) x012abcy' },
    { exactSecrets: ['qwerty', 'qwertuy', '012abc'], environmentValues: ['pw9'] },
  )).toBe('x[REDACTED:exact-secret]y x[REDACTED:exact-secret]y ([REDACTED:env]) x012abcy');
});
