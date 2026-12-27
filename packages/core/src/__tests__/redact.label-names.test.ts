import { describe, expect, it } from 'vitest';
import { performance } from 'node:perf_hooks';

import { redactSecrets, redactValue } from '../redact.js';

// Made-up values built at runtime; no credential literal enters the repository.
const value = ['Zq7', 'mango', 'Rt5'].join('');
const second = ['bn4', 'walnut'].join('');
const shaped = ['sk', 'abcdefghijklmnopqrstuvwxyz0123'].join('-');
const MASK = '[REDACTED:labeled_secret]';
const redact = (input: string): string => redactSecrets({ input }, { redactPii: false });
const assign = (name: string, text = value): string => `${name}=${text}`;

const PREFIXED = [
  'DB_PASSWORD', 'db-password', 'dbPassword', 'DBPassword', '--password', 'MYSQL_PWD', 'JWT_SECRET',
  'STRIPE_API_KEY', 'openaiApiKey', 'GITHUB_TOKEN', 'slackToken', 'app_client_secret', 'session_cookie',
  'AWS_SECRET_ACCESS_KEY', 'aws_secret_access_key', 'secret_access_key', 'secretAccessKey', 'SecretAccessKey',
  'secret-access-key', 'ssh_private_key', 'PGPASSWORD',
];

// Secrets that begin like code, a count or a field name.
const openCall = ['horse', '(battery9'].join('');
const openGeneric = ['corn', '<cob7'].join('');
const digits = ['4829', '1377'].join('');
const lowercase = ['qwertyuiop', 'asdfgh'].join('');
const LOOKALIKES = [
  { name: 'DB_PASSWORD', text: openCall }, { name: 'db_password', text: openGeneric },
  { name: 'otp_token', text: digits }, { name: 'slack_token', text: lowercase },
];

const UNTOUCHED = [
  'sort_key=name', 'primary_key=id', 'primaryKey=id', 'dataKey=revenue', 'series-key: total',
  'next_token=42', 'max_token=100', 'max_tokens=100', 'csrf_token=authenticity_token',
  'nextPageToken=Ab3xY9', 'stop_token=Ab3xY9', 'monkey=1', 'turnkey=yes', 'OLDPWD=/home/demo',
  'INIT_PWD=/srv/demo', 'has_password=true', 'requirePassword: false', 'PASSWORD_MIN_LENGTH=8',
  'password_policy=strict', 'token_type=bearer', 'generateToken: () => next()', 'apiToken: string;',
  'confirmationToken: approval.confirmationToken });', 'const RunStoreToken = token<RunStore>({ id });',
  'dbPassword: readFromVault(name),', 'const actionToken = parts[index];', '"set_secret": {',
  'counts: { exact_secret: 2 }', 'generateToken: (input) => input',
  'sessionCookie: { secure: true }', 'readCookie: () => document.cookie', 'has_cookie: true',
];

describe('@jini-ai/core — redact — a secret label ending a longer name', () => {
  it.each(PREFIXED)('masks the value of %s and keeps the name', (name) => {
    expect(redact(assign(name))).toBe(assign(name, MASK));
    expect(redact(`export ${assign(name)} done`)).toBe(`export ${assign(name, MASK)} done`);
    expect(redact(`{"${name}":"${value}","page":2}`)).toBe(`{"${name}":"${MASK}","page":2}`);
    // The aggressive policy may also mask a long name itself; the value must be gone either way.
    expect(redactSecrets({ input: assign(name) }, { policy: 'aggressive' })).toContain(`=${MASK}`);
  });

  it.each(PREFIXED)('masks the structured field %s', (name) => {
    expect(redactValue({ value: { [name]: value, page: 2 } })).toEqual({ [name]: MASK, page: 2 });
  });

  it.each(LOOKALIKES)('masks a $name value that only looks ordinary', ({ name, text }) => {
    expect(redact(assign(name, text))).toBe(assign(name, MASK));
    expect(redact(`${name}: ${text}`)).toBe(`${name}: ${MASK}`);
    expect(redactValue({ value: { [name]: text } })).toEqual({ [name]: MASK });
  });

  it('masks a numeric token field', () => {
    expect(redactValue({ value: { otp_token: Number(digits) } })).toEqual({ otp_token: MASK });
  });

  it.each(['session_cookie', 'sessionCookie', 'SESSION_COOKIE'])('masks every pair of a %s header', (name) => {
    expect(redact(`${name}: a=${value}; b=${second}`)).toBe(`${name}: ${MASK}`);
  });

  it('reads a closed call as code only after a gap', () => {
    const call = `${openCall})`;
    expect(redact(assign('db_password', call))).toBe(assign('db_password', MASK));
    expect(redact(`db_password = ${call}`)).toBe(`db_password = ${call}`);
  });

  it.each(UNTOUCHED)('leaves %s as written', (input) => {
    expect(redact(input)).toBe(input);
  });

  it('leaves ordinary structured fields', () => {
    const ordinary = {
      sort_key: 'name', primaryKey: 'id', next_token: 'abc', nextPageToken: 'Ab3xY9', max_token: 100,
      csrf_token: 'authenticity_token', has_password: 'false', PASSWORD_MIN_LENGTH: 8, monkey: '1',
    };
    expect(redactValue({ value: ordinary })).toEqual(ordinary);
  });

  it('keeps cookie settings under a longer name', () => {
    const input = { sessionCookie: { name: 'sid', secure: true } };
    expect(redactValue({ value: input })).toEqual(input);
  });

  it('still requires a credential shape of a longer name ending in key', () => {
    expect(redact(`cache_key=${shaped}`)).not.toContain(shaped);
    expect(redactValue({ value: { cacheKey: 'row-7' } })).toEqual({ cacheKey: 'row-7' });
  });

  it.each([
    { name: 'a chain of longer names', input: `token: DB_PASSWORD: ${value}`, expected: `token: DB_PASSWORD: ${MASK}` },
    { name: 'a label glued inside the value', input: `password=my_secret:${value}`, expected: `password=${MASK}` },
    { name: 'a label after a word that only ends in key', input: `monkey=password=${value}`, expected: `monkey=password=${MASK}` },
    { name: 'a URL parameter beside another', input: `?db.password=${value}&page=2`, expected: '?db.password=[REDACTED:labeled_secret]&page=2' },
  ])('masks $name', ({ input, expected }) => {
    expect(redact(input)).toBe(expected);
  });

  it('leaves a header already masked under a longer header name alone', () => {
    expect(redact(`my-x-api-key=${value} tail`)).toBe('my-x-api-key=[REDACTED:api_key_header] tail');
  });

  it('masks a dotted value that does not refer to a label', () => {
    expect(redact(`db_password=${value}.${second}`)).toBe(`db_password=${MASK}`);
  });

  it.each(["\\'", '\\"'])('masks a whole value inside escaped quotes %s', (quote) => {
    const input = `run password=${quote}${value} ${second}${quote} now`;
    const expected = `run password=${quote}${MASK}${quote} now`;
    expect(redact(input)).toBe(expected);
    expect(redact(expected)).toBe(expected);
    expect(redact(`db_password=${quote}${value} ${second}`)).toBe(`db_password=${quote}${MASK}${quote}`);
  });

  it.each([
    { input: 'list --sort-key name --next-page-token 42 --max-token 100', expected: 'list --sort-key name --next-page-token 42 --max-token 100' },
    { input: `connect --dbpassword-prod ${value} --port 5432`, expected: `connect --dbpassword-prod ${MASK} --port 5432` },
    { input: `dbpassword_prod=${value}`, expected: `dbpassword_prod=${MASK}` },
    { input: `credential refresh secret_value=${value} status=failed`, expected: `credential refresh secret_value=${MASK} status=failed` },
    { input: `environment password_prod=${value}`, expected: `environment password_prod=${MASK}` },
    { input: `command: connect --db-password "${value} ${second}" --port 5432`, expected: `command: connect --db-password "${MASK}" --port 5432` },
    { input: `command: connect --password ${value} --port 5432`, expected: `command: connect --password ${MASK} --port 5432` },
    { input: `connection rejected dbpassword=${value}`, expected: `connection rejected dbpassword=${MASK}` },
    { input: `Access Token: ${value}`, expected: `Access Token: ${MASK}` },
    { input: 'rules password_policy=strict password_min_length=8 token_type=bearer', expected: 'rules password_policy=strict password_min_length=8 token_type=bearer' },
    { input: 'command: connect --password --help', expected: 'command: connect --password --help' },
    { input: 'Access Token: should be rotated', expected: 'Access Token: should be rotated' },
  ])('masks credentials in diagnostic text and preserves the surrounding fields', ({ input, expected }) => {
    expect(redact(input)).toBe(expected);
    expect(redact(expected)).toBe(expected);
  });

  it.each([3, 7, 15])('masks an escaped value between quotes preceded by %i backslashes', (depth) => {
    const quote = String.fromCharCode(92).repeat(depth) + '"';
    const input = `password=${quote}${value} ${second}${quote} status=failed`;
    const expected = `password=${quote}${MASK}${quote} status=failed`;
    expect(redact(input)).toBe(expected);
    expect(redact(expected)).toBe(expected);
    expect(redact(`{${quote}password${quote}:${quote}${value} ${second}${quote}}`))
      .toBe(`{${quote}password${quote}:${quote}${MASK}${quote}}`);
  });

  it.each(['secret_value', 'password_prod', 'dbpassword', 'Access Token', 'dbpassword_prod'])('masks the structured field %s', (name) => {
    expect(redactValue({ value: { [name]: value } })).toEqual({ [name]: MASK });
  });

  it('keeps a supplied secret that spells a longer label name readable as a label', () => {
    expect(redactSecrets({ input: assign('db_password') }, { exactSecrets: ['password'] }))
      .toBe(assign('db_password', MASK));
  });

  it.each([
    { name: 'prefixed labels in one run', unit: 'a_token=a,', control: 'a_tokem=a ' },
    { name: 'glued label words', unit: 'xsecret=', control: 'xsecreT_ ' },
    { name: 'brackets that never close', unit: 'a_secret: b( ', control: 'a_secret: bx ' },
    { name: 'escaped quotes that never close', unit: "a_secret=\\' ", control: "a_secreT=\\' " },
  ])('stays linear on $name', ({ unit, control }) => {
    const fill = (piece: string): string => piece.repeat(Math.ceil(65536 / piece.length)).slice(0, 65536);
    const fastest = (input: string): number => Math.min(...[1, 2, 3, 4, 5].map(() => {
      const start = performance.now();
      redact(input);
      return performance.now() - start;
    }));
    expect(fastest(fill(unit)) / fastest(fill(control))).toBeLessThan(25);
  });
});
