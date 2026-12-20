// Inputs span every original rule plus collisions where a lexical rule could split a credential.
export const conservativeVectors: Array<{ input: string; secrets: string[]; exactSecrets?: Array<string | null | undefined> }> = [
  ...[
    'sk-lf-abcdefghijklmnopqrstuvwx', 'pk-lf-abcdefghijklmnopqrstuvwx',
    'sk-proj-abcdefghijklmnopqrstuvwxyz', 'sk-ant-' + 'a'.repeat(100),
    'gho_' + 'a'.repeat(36), 'ghp_' + 'a'.repeat(36), 'ghs_' + 'a'.repeat(300),
    'github_pat_' + 'a'.repeat(80), 'npm_' + 'a'.repeat(36),
    'AKIAABCDEFGHIJKLMNOP', 'AQ.' + 'a'.repeat(25), 'AIza' + 'a'.repeat(35),
    'xoxb-1234567890-abcdefg', 'sk_live_' + 'a'.repeat(20), 'pk_test_' + 'a'.repeat(20),
    'fm2_' + 'a'.repeat(10) + '+' + 'b'.repeat(10) + '/',
    'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0In0.dGhpcyBpcyBhIGZha2Ugc2ln',
    'person@example.com', '10.20.30.40', '(415) 555-1234', '5500 0000 0000 0004',
  ].map(secret => ({ input: `before ${secret} after`, secrets: [secret] })),
  { input: 'Authorization: Bearer abcdefghijklmnopqrstuvwx', secrets: ['abcdefghijklmnopqrstuvwx'] },
  { input: 'bearer short', secrets: ['short'] },
  { input: 'x-api-key: "abcd1234"', secrets: ['abcd1234'] },
  { input: 'api-key=abcd1234;', secrets: ['abcd1234'] },
  { input: 'x-goog-api-key: small', secrets: ['small'] },
  { input: 'https://example.com/x?api_key=SECRETVALUE&other=1', secrets: ['SECRETVALUE'] },
  { input: 'https://example.com/x?key=abc#tail&other=1', secrets: ['abc#tail'] },
  ...['authorization', 'bearer', 'api_key', 'access-token', 'refresh_token', 'client-secret', 'password', 'secret', 'cookie']
    .map(label => ({ input: `${label}=short-value`, secrets: ['short-value'] })),
  { input: 'arbitrary literal a.*+$?()[]{}|\\tail echo a.*+$?()[]{}|\\tail',
    secrets: ['a.*+$?()[]{}|\\tail'], exactSecrets: ['a.*+$?()[]{}|\\tail', '', null, undefined] },
  { input: 'known person@example.com-with-suffix credential', secrets: ['person@example.com-with-suffix'],
    exactSecrets: ['person@example.com', 'person@example.com-with-suffix'] },
];

export const aggressiveVectors = [
  'A'.repeat(32), '1234567890'.repeat(4), 'abcd-1111-bbbb-2222-eee',
  'ERR-AAAA-1111-BBBB-2222ffff', 'delegated-tool-callz',
];
