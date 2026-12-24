import assert from "node:assert/strict";
import { test } from "vitest";

import { redactLogText } from "../log-buffer.js";
import { redactSecretShapes as redact } from "../redaction/secrets-only.js";
const policy = { additionalRules: [{ kind: "examplehost_api_key", pattern: /(examplehost_ak_[0-9a-f]{12}\.)[A-Za-z0-9_-]{20,}/g, replacement: ({ match: m }: { match: readonly (string | undefined)[] }) => `${m[1]}[REDACTED:examplehost_api_key]` }] };
const redactSecretShapes = (text: string) => redact({ text, policy });

/**
 * @file `redactSecretShapes` — the pure engine behind the tool-failure redactor
 * (`assistant/tool-failure-redaction.ts`).
 *
 * None of the strings below are real credentials. Every secret-shaped value is built at runtime
 * (string concatenation / `.repeat`), the same technique `secret-scan-guard.test.ts` uses for its
 * own fixtures — a real-length literal here would make `npm run check:secret-scan` go red on this
 * very file. See that file's header for the precedent.
 */

test("blanks every secret shape, and the secret substring is absent from the output", () => {
  const secrets: Record<string, readonly [input: string, expected: string, payload: string]> = {
    "Stripe live key": [["sk", "live", ""].join("_") + "Ab3".repeat(8), "[REDACTED:stripe_key]", "Ab3".repeat(8)],
    "Stripe test key": [["sk", "test", ""].join("_") + "Cd4".repeat(8), "[REDACTED:stripe_key]", "Cd4".repeat(8)],
    "Stripe restricted key": [["rk", "live", ""].join("_") + "Ef5".repeat(8), "[REDACTED:stripe_key]", "Ef5".repeat(8)],
    "Stripe webhook secret": [["whsec", ""].join("_") + "Gh6".repeat(10), "[REDACTED:stripe_key]", "Gh6".repeat(10)],
    "GitHub classic PAT (ghp_)": ["ghp_" + "a1".repeat(18), "[REDACTED:credential]", "a1".repeat(18)],
    "GitHub OAuth token (gho_)": ["gho_" + "b2".repeat(18), "[REDACTED:credential]", "b2".repeat(18)],
    "GitHub server token (ghs_)": ["ghs_" + "c3d4".repeat(8), "[REDACTED:github_token]", "c3d4".repeat(8)],
    "GitHub fine-grained PAT": ["github_pat_" + "x1".repeat(45), "[REDACTED:credential]", "x1".repeat(45)],
    "Authorization: Bearer": ["Authorization: Bearer " + "tok".repeat(20), "Authorization: Bearer [REDACTED:auth_header]", "tok".repeat(20)],
    "Authorization: Basic": ["Authorization: Basic " + "QWxhZGRpbjpvcGVuc2VzYW1l", "Authorization: Basic [REDACTED:auth_header]", "QWxhZGRpbjpvcGVuc2VzYW1l"],
    "x-api-key header": ["x-api-key: " + "sekret".repeat(6), "x-api-key: [REDACTED:auth_header]", "sekret".repeat(6)],
    "bare Bearer token with a digit": ["Use " + "Bearer " + "k3y".repeat(6), "Use Bearer [REDACTED:bearer_token]", "k3y".repeat(6)],
    "AWS AKIA key": ["AKIA" + "Q".repeat(16), "[REDACTED:credential]", "Q".repeat(16)],
    "AWS ASIA key": ["ASIA" + "Q".repeat(16), "[REDACTED:aws_access_key]", "Q".repeat(16)],
    JWT: ["eyJ" + "a".repeat(10) + "." + "eyJ" + "b".repeat(10) + "." + "c".repeat(10), "[REDACTED:jwt]", "c".repeat(10)],
    "Google AIza key": ["AIza" + "x".repeat(35), "[REDACTED:credential]", "x".repeat(35)],
    "Anthropic sk-ant- key": ["sk-ant-" + "x".repeat(95), "[REDACTED:credential]", "x".repeat(95)],
    "OpenAI sk-proj- key": [["sk", "proj", ""].join("-") + "Ab3".repeat(8), "[REDACTED:openai_key]", "Ab3".repeat(8)],
    "PEM block, multi-line": [[["-----BEGIN", "PRIVATE", "KEY-----"].join(" "), "MIIEv...", ["-----END", "PRIVATE", "KEY-----"].join(" ")].join("\n"), "[REDACTED:private_key]", "MIIEv..."],
    "PEM block, truncated (no END)": [[["-----BEGIN", "PRIVATE", "KEY-----"].join(" "), "MIIEv..."].join("\n"), "[REDACTED:private_key]", "MIIEv..."],
    "password= assignment": ["password=" + "Sw0rdFish!".repeat(2), "password=[REDACTED:labeled_secret]", "Sw0rdFish!".repeat(2)],
    'JSON "client_secret"': ['"client_secret":"' + "abc123XYZ".repeat(3) + '"', "\"client_secret\":\"[REDACTED:labeled_secret]\"", "abc123XYZ".repeat(3)],
    "?api_key= query param": ["?api_key=" + "q1w2e3r4t5".repeat(2), "?api_key=[REDACTED:labeled_secret]", "q1w2e3r4t5".repeat(2)],
  };

  for (const [label, [secret, expected, payload]] of Object.entries(secrets)) {
    const { text, redactions } = redactSecretShapes(secret);
    assert.ok(redactions >= 1, `${label}: expected at least one redaction`);
    assert.equal(text.includes(secret), false, `${label}: secret substring survived redaction: ${text}`);
    assert.equal(text, expected, `${label}: the complete value must be replaced`);
    assert.equal(text.includes(payload), false, `${label}: secret payload survived redaction`);
  }
});

test("a Postgres URL's user:pass is blanked; the host, port, path and IP are kept exactly", () => {
  const { text, redactions } = redactSecretShapes("postgres://u:p4ss@10.0.4.7:5432/db");
  assert.equal(text, "postgres://[REDACTED:url_credentials]@10.0.4.7:5432/db");
  assert.equal(redactions, 1);
});

test("an Authorization header inside a longer message is blanked without eating the IP or cause that follows it", () => {
  const token = "abc123DEF456ghi789";
  const { text, redactions } = redactSecretShapes(`request failed (Authorization: Bearer ${token}): connect ECONNREFUSED 10.0.4.7:443`);
  assert.equal(text, "request failed (Authorization: Bearer [REDACTED:auth_header]): connect ECONNREFUSED 10.0.4.7:443");
  assert.equal(redactions, 1);
});

test("a ExampleHost API key keeps its key-id prefix and blanks only the secret half", () => {
  const keyId = "0123456789ab";
  const secretHalf = "Zz9".repeat(15);
  const { text, redactions } = redactSecretShapes(`examplehost_ak_${keyId}.${secretHalf}`);
  assert.equal(text, `examplehost_ak_${keyId}.[REDACTED:examplehost_api_key]`);
  assert.equal(redactions, 1);
});

test("UNCHANGED: text with nothing secret-shaped in it is returned byte-for-byte, with redactions === 0", () => {
  const unchanged = [
    "MEMBERS_NOT_FOUND: member 'leona@example.com' was not found",
    "connect ECONNREFUSED 10.0.4.7:443",
    "ENOENT: no such file or directory, open '/Users/x/.examplehost/root.key'",
    "requires a Bearer token",
    "Basic authentication is not supported",
    "token expired at 1726500000123",
    "password: must be at least 8 characters",
    "custom_credential_make_request failed",
    "ERR-3F9A-1C2B-7D4E-8A60",
  ];

  for (const text of unchanged) {
    const result = redactSecretShapes(text);
    assert.equal(result.text, text, `expected no change to: ${text}`);
    assert.equal(result.redactions, 0, `expected zero redactions for: ${text}`);
  }
});

test("idempotent: redacting an already-redacted text a second time changes nothing further", () => {
  const secret = ["sk", "live", ""].join("_") + "Ab3".repeat(8);
  const first = redactSecretShapes(`Authorization: Bearer ${"tok".repeat(20)} stripe=${secret}`);
  assert.ok(first.redactions >= 1);

  const second = redactSecretShapes(first.text);
  assert.equal(second.text, first.text);
  assert.equal(second.redactions, 0);
});

test("redactions counts every value blanked, not just whether any were found", () => {
  const first = ["sk", "live", ""].join("_") + "Ab3".repeat(8);
  const second = "ghp_" + "a1".repeat(18);
  const { redactions } = redactSecretShapes(`first=${first} second=${second}`);
  assert.equal(redactions, 2);
});

test("an empty string is returned unchanged, with redactions === 0", () => {
  assert.deepEqual(redactSecretShapes(""), { text: "", redactions: 0 });
});

// 2026-09-16 security review: the shapes below all LEAKED their secret verbatim before this
// commit. Each one is a form a real tool-failure message reaches us in — `util.inspect` of a
// request config, a YAML/pretty-printed body, a JSON error body embedded inside another JSON
// string, a DSN whose password was never percent-encoded.

test("a `label: value` colon form is blanked for every secret label, quoted or bare", () => {
  const value = "abcd1234efgh5678ijkl";
  const cases: [string, string][] = [
    [`api_key: ${value}`, `api_key: [REDACTED:labeled_secret]`],
    [`access_token: ${value}`, `access_token: [REDACTED:labeled_secret]`],
    [`password: ${value}`, `password: [REDACTED:labeled_secret]`],
    // `util.inspect` / a single-quoted JS or Python literal.
    [`{ api_key: '${value}' }`, `{ api_key: '[REDACTED:labeled_secret]' }`],
    [`{'client_secret': '${value}'}`, `{'client_secret': '[REDACTED:labeled_secret]'}`],
    // A header-ish label the auth_header rule's hyphenated list does not spell.
    [`x_api_key: ${value}`, `x_api_key: [REDACTED:labeled_secret]`],
  ];

  for (const [input, expected] of cases) {
    const { text, redactions } = redactSecretShapes(input);
    assert.equal(text.includes(value), false, `secret survived: ${text}`);
    assert.equal(text, expected);
    assert.equal(redactions, 1, `expected exactly one redaction for: ${input}`);
  }
});

test("a JSON error body embedded inside another JSON string still has its escaped-quote value blanked", () => {
  const value = "abcd1234efgh5678ijkl";
  const nested = JSON.stringify(JSON.stringify({ api_key: value }));

  const { text } = redactSecretShapes(`upstream said ${nested}`);

  assert.equal(text.includes(value), false, `secret survived: ${text}`);
});

test("a DSN password containing an un-encoded @ is blanked WHOLE, not up to its first @", () => {
  const { text, redactions } = redactSecretShapes("connect failed: postgres://u:p@ss4@10.0.4.7:5432/db");

  assert.equal(text, "connect failed: postgres://[REDACTED:url_credentials]@10.0.4.7:5432/db");
  assert.equal(redactions, 1);
});

test("a truncated Anthropic key — too short for SECRET_PATTERNS' 90-char rule — is still blanked", () => {
  const truncated = ["sk", "ant", "api03", ""].join("-") + "x".repeat(50);

  const { text } = redactSecretShapes(`upstream 401 for ${truncated}`);

  assert.equal(text.includes(truncated), false, `secret survived: ${text}`);
});

test("every newly covered shape is still idempotent, including the DSN one", () => {
  const value = "abcd1234efgh5678ijkl";
  const inputs = [
    `api_key: ${value}`,
    `{ api_key: '${value}' }`,
    `postgres://u:p@ss4@10.0.4.7:5432/db`,
    JSON.stringify(JSON.stringify({ api_key: value })),
    ["sk", "ant", "api03", ""].join("-") + "x".repeat(50),
  ];

  for (const input of inputs) {
    const first = redactSecretShapes(input);
    const second = redactSecretShapes(first.text);
    assert.equal(second.text, first.text, `not stable: ${input}`);
    assert.equal(second.redactions, 0, `re-redacted on a second pass: ${first.text}`);
  }
});

test('vendor rules retain precedence over an injected application-key format', () => {
 const prefix = 'examplehost_ak_0123456789ab.';
 const secret = ['sk', 'proj', ''].join('-') + 'x'.repeat(24);
 assert.deepEqual(redactSecretShapes(prefix + secret), { text: prefix + '[REDACTED:openai_key]', redactions: 1 });
});

// Opaque credentials can resemble references; punctuation or letter-only values are no exemption.
test("literal credentials require redaction outside unambiguous code references", () => {
  const literals = [
    'Authorization: Bearer ya29.a0AfH6SMBxyzQWERTYuiop1234',
    'Bearer ya29.a0AfH6SMBxyzQWERTYuiop1234',
    'Authorization: Token abcdefghij.klmnopqrst1',
    'token=ya29.a0AfH6SMBxyzQWERTYuiop1234',
    'client_secret=Abc.Def.Ghi',
    'password=hunter.two',
    'token: AbCdEfGhIjKlMnOpQrStUv',
    '{ apiKey: x, token: AbCdEfGhIjKlMnOpQrStUv }',
    'Authorization: Bearer config.longTokenReference2',
    'Bearer config.longTokenReference2',
    'token: credential.token',
    'token: config.apiKey',
    'token: process.env.X',
    'token: accessTokenReference',
    '{ token: tokenReference2 }',
  ];
  for (const text of literals) {
    const first = redactSecretShapes(text);
    assert.ok(first.redactions > 0, text);
    assert.deepEqual(redactSecretShapes(first.text), { text: first.text, redactions: 0 });
  }
});

// Round 6 tokenizes literals; Round 6b also catches short values directly after secret names.
// Split/computed credentials remain outside the owner-approved threat model.
const codePolicy = { ...policy, codeAware: true };
const opaque = "q7R2" + "m9Z4p6T8v3X5n1K0";
const vendor = ["sk", "proj", ""].join("-") + "Ab3".repeat(8);

for (const [label, code] of [
  ["unrelated literal", `const message = '${opaque}';`],
  ["regex containing quote", `const re = /'/; const value = '${opaque}';`],
  ["blank lines", `const value =\n\n ref + '${opaque}';`],
  ["call argument", `headers.set('x-api-key', '${opaque}');`],
  ["parameter default", `function f(token = '${opaque}') {}`],
  ["destructuring default", `const { token = '${opaque}' } = opts;`],
  ["sibling property", `{ token: ref, message: '${opaque}' }`],
  ["reference after verification", `verifyCredential(ref); const value = '${opaque}';`],
  ["TS angle assertion", `const value = <string>'${opaque}';`],
  ["TS generic arrow", `const value = <T>(x: T) => '${opaque}';`],
  ["TS declaration", `const value: string = '${opaque}';`],
  ["TSX following literal", `const view = <Widget />; const value = '${opaque}';`],
  ["TSX attribute", `<Widget value="${opaque}" />`],
  ["nested interpolation literal", "const value = `prefix ${'" + opaque + "'}`;"],
  ["template head", "const value = `" + opaque + "${ref}`;"],
  ["template middle", "const value = `${a}" + opaque + "${b}`;"],
  ["template tail", "const value = `${ref}" + opaque + "`;"],
  ["template without interpolation", "const value = `" + opaque + "`;"],
  ["unclosed literal", `const value = '${opaque}`],
] as const) {
  test(`code-aware tokenizer catches ${label}`, () => {
    const first = redact({ text: code, policy: codePolicy });
    assert.equal(first.text.includes(opaque), false);
    assert.equal(first.redactions, 1);
    assert.deepEqual(redact({ text: first.text, policy: codePolicy }), { text: first.text, redactions: 0 });
  });
}

for (const [label, code, payload] of [
  ["Google OAuth literal", `const value = '${"ya29." + "a0AfH6SMBxyzQWERTYuiop1234"}';`, "a0AfH6SMBxyzQWERTYuiop1234"],
  ["SendGrid literal", `const value = '${"SG." + "a".repeat(22) + "." + "b".repeat(30)}';`, "b".repeat(30)],
  ["vendor literal", `const message = '${vendor}';`, vendor],
  ["line comment", `// pasted ${vendor}\nconst value = ref;`, vendor],
  ["hashbang comment", `#!/bin/tool ${vendor}\n`, vendor],
  ["block comment", `/* pasted ${vendor} */`, vendor],
  ["strict comment", "// password=hunter2", "hunter2"],
  ["static bearer", "const header = `Bearer " + "abc123def456ghi789" + "${ref}`;", "abc123def456ghi789"],
  ["caller rule", `const value = 'examplehost_ak_0123456789ab.${"a".repeat(25)}';`, "a".repeat(25)],
] as const) {
  test(`code-aware tokenizer retains ${label} rules`, () => {
    const result = redact({ text: code, policy: codePolicy });
    assert.ok(result.redactions > 0);
    assert.equal(result.text.includes(payload), false);
  });
}

test("code-aware tokenizer preserves references, i18n, paths, hashes and low-entropy values", () => {
  for (const code of [
    'Authorization: `Bearer ${config.token}`', '{ token: credential.token }',
    'const token = await getToken()', 'const apiKey = process.env.API_KEY;',
    "t('settings.auth.passwordLabel')", "t('auth.password.placeholder2')",
    "const keyName = 'primaryKeyColumn';", "const cookieName = 'session_id_v2';",
    "verifyCredential(ref); const error = 'invalid_credential_v2';",
    "const tokenUrl = 'https://example.com/oauth/token';", "const path = './data/tokens.json';",
    "const path = 'data/tokens/file123456789.json';",
    "const hash = 'f47ac10b58cc4372a5670e02b2c3d479';",
    `const hash = '${"abcdef0123456789".repeat(2)}';`,
    `const value = '${"a1".repeat(16)}';`,
    "const value = 'abc123def456ghi789';",
    `// opaque ${opaque}`, `const re = /${opaque}/;`,
    "const token = `Bearer ${config.token}`;",
  ]) assert.deepEqual(redact({ text: code, policy: codePolicy }), { text: code, redactions: 0 }, code);
});

test("code-aware entropy boundaries require length, mixed letters/digits and 3.5 bits", () => {
  for (const content of [opaque.slice(0, 19), "AbCdEfGhIjKlMnOpQrStUv", "123456789012345678901", "a1".repeat(20)]) {
    const text = `const value = '${content}';`;
    assert.deepEqual(redact({ text, policy: codePolicy }), { text, redactions: 0 });
  }
  for (const content of [opaque, "abcg01234567".repeat(2), "abcdef0123456789".repeat(3)]) {
    const text = `const value = '${content}';`;
    assert.equal(redact({ text, policy: codePolicy }).redactions, 1);
  }
});

// Theme vendor JS (kuinetic, lightbox) tripped high_entropy on selector/CSS strings; real keys
// are key-alphabet only, so punctuation-bearing literals never reach the entropy check.
test("code-aware entropy check ignores selector, CSS, regex and minified literals", () => {
  for (const code of [
    `el.matches("[data-kui-fx~='carousel-3d-inside']");`,
    `style.textContent = "dialog.kui-lightbox[open].is-open{opacity:1;}";`,
    `document.querySelectorAll("#kui-3d>.item2:nth-child(2n+1)");`,
    `const source = "^(?:[a-z0-9]{2,8})x1y2z3w4$";`,
    `const chunk = "a.b(c,1),d(e2,f3)g4h5i6j7";`,
  ]) assert.deepEqual(redact({ text: code, policy: codePolicy }), { text: code, redactions: 0 }, code);
});

test("code-aware entropy check still flags key-alphabet literals", () => {
  for (const content of ["Zq7xK2mP9vR4tL8wN3bY6cH1", "QWxhZGRpbjpvcGVuIHNlc2FtZQ=="]) {
    const text = `const k = "${content}";`;
    assert.deepEqual(redact({ text, policy: codePolicy }), { text: 'const k = "[REDACTED:high_entropy]";', redactions: 1 });
  }
});

test("code-aware token spans preserve syntax and count independent literals", () => {
  const text = `const a = '${opaque}'; /* ok */ const b = \`${opaque}\`;`;
  assert.deepEqual(redact({ text, policy: codePolicy }), {
    text: "const a = '[REDACTED:high_entropy]'; /* ok */ const b = `[REDACTED:high_entropy]`;",
    redactions: 2,
  });
});

for (const [label, code, payload] of [
  ["password property", '{ password: "hunter2hunter2xx" }', "hunter2hunter2xx"],
  ["api_key assignment", 'api_key = "abc123def456ghi"', "abc123def456ghi"],
  ["token declaration", "const token = 'abc123def456ghi789'", "abc123def456ghi789"],
  ["first named call argument", "headers.set('x-api-key', 'abc123def456ghi789')", "abc123def456ghi789"],
  ["quoted authorization property", "{ 'Authorization': 'Bearer abc123def456ghi789' }", "abc123def456ghi789"],
  ["member assignment", "config.githubToken = 'abcdefgh'", "abcdefgh"],
  ["camel-case API key", "const apiKey = 'abcdefgh'", "abcdefgh"],
  ["plural suffix", "const client_secrets = 'abcdefgh'", "abcdefgh"],
  ["comments and line breaks", "headers.set(/* key */ 'x-api-key' /* gap */,\n/* value */ 'abcdefgh')", "abcdefgh"],
  ["static template", "const private_key = `abcdefgh`", "abcdefgh"],
  ["Basic scheme", "const auth = 'Basic abcdefgh'", "abcdefgh"],
  ["Token scheme", "const auth = 'Token abcdefgh'", "abcdefgh"],
  ["template static prefix", "const password = `abcdefgh${reference}`", "abcdefgh"],
  ["identifier comments", "const token /* name */ = /* value */ 'abcdefgh'", "abcdefgh"],
] as const) {
  test(`code-aware adjacency catches ${label} once`, () => {
    const first = redact({ text: code, policy: codePolicy });
    assert.equal(first.redactions, 1);
    assert.equal(first.text.includes(payload), false);
    assert.deepEqual(redact({ text: first.text, policy: codePolicy }), { text: first.text, redactions: 0 });
  });
}

test("code-aware adjacency requires an immediate static value and a secret suffix", () => {
  for (const code of [
    "t('settings.auth.passwordLabel')", "{ password: t('auth.password.placeholder2') }",
    "keyName = 'primaryKeyColumn'", "cookieName = 'session_id_v2'",
    "token = await getToken()", "password = config.password",
    "password('abcdefgh')", "obj.token('abcdefgh')", "getToken('abcdefgh')",
    "const token = `Bearer ${config.token}`", "const token = `${config.token}`",
    "const token = '1234567'", "const token = 'two words'", "const token = 'Bearer two words'",
    "set(other, 'x-api-key', 'abcdefgh')", "set('x-api-key' + suffix, 'abcdefgh')",
    "const pair = ('x-api-key', 'abcdefgh')", "if ('x-api-key', 'abcdefgh') {}",
    "const value = { cookieName: 'session_id_v2' }",
    "getToken() + 'abcdefgh'", "const token = String('abcdefgh')",
    "set('x-api-key', ref, 'abcdefgh')",
    "{ token: 'upload-token' }", "const token = 'access_token_name'", "{ password: 'auth.password.label' }",
    "const auth = 'Bearer upload-token'",
  ]) assert.deepEqual(redact({ text: code, policy: codePolicy }), { text: code, redactions: 0 }, code);
});

test("code-aware adjacency counts separate values without leaking context between them", () => {
  const code = "{ password: 'abcdefgh', cookieName: 'session_id_v2', token: 'ijklmnop' }";
  assert.deepEqual(redact({ text: code, policy: codePolicy }), {
    text: "{ password: '[REDACTED:labeled_secret]', cookieName: 'session_id_v2', token: '[REDACTED:labeled_secret]' }",
    redactions: 2,
  });
});

// Content-addressed plugin package files are public code/docs/manifests: only vendor key formats count.
const vendorPolicy = { ...policy, vendorOnly: true };

test("vendor-only scan ignores labels, header placeholders, prose assignments and opaque ids", () => {
  for (const text of [
    '{"i18n":{"es":{"API token": "Token de API", "token": "Zq7xK2mP9vR4tL8wN3bY6cH1"}}}',
    "Authorization: Bearer <API_KEY>", " * @param {{ authorization: string }} headers",
    'curl -H "x-api-key: YOUR_KEY_HERE_0123456789"', "password=hunter2hunter2", "api_key: abc123def456ghi789",
    "Cookie: session=abc123def456", "postgres://user:password@localhost:5432/db", "Bearer abcdef0123456789abcdef",
    '["us-west2", "europe-west4-drams3a", "asia-southeast1-eqsg3a"]', '{"id": "s3-compatible-q7R2m9Z4p6T8v3X5n1K0"}',
  ]) assert.deepEqual(redact({ text, policy: vendorPolicy }), { text, redactions: 0 }, text);
});

test("vendor-only scan still blanks every vendor key shape, PEM block, JWT and host format", () => {
  const cases: [string, string][] = [
    [["sk", "proj", ""].join("-") + "Ab3".repeat(8), "openai_key"],
    ["gh" + "p_" + "a1".repeat(18), "credential"],
    ["AK" + "IA" + "ABCDEFGHIJKLMNOP", "credential"],
    ["ya" + "29." + "a0AfH6SMBxyzQWERTYuiop1234", "google_oauth"],
    ["S" + "G." + "abcdefghijklmnop" + "." + "qrstuvwxyzABCDEF", "sendgrid_key"],
    ["sk" + "_live_" + "a1B2".repeat(6), "stripe_key"],
    ["eyJ" + "hbGciOiJIUzI1NiJ9" + ".eyJ" + "zdWIiOiIxMjM0NTY3ODkwIn0" + ".abcdefghijk", "jwt"],
    ["-----BEGIN " + "PRIVATE KEY-----\nabc\n-----END " + "PRIVATE KEY-----", "private_key"],
    ["examplehost_ak_0123456789ab." + "x".repeat(24), "examplehost_api_key"],
  ];
  for (const [secret, kind] of cases) {
    const first = redact({ text: `{"apiKey": "${secret}"}`, policy: vendorPolicy });
    assert.ok(first.redactions >= 1 && first.text.includes(`[REDACTED:${kind}]`), `${kind}: ${first.text}`);
    assert.equal(first.text.includes(secret), false, kind);
    assert.deepEqual(redact({ text: first.text, policy: vendorPolicy }), { text: first.text, redactions: 0 });
  }
});

// L10 Stryker survivors (secrets-only.ts:221-229): each early-out of the unlabeled-key check alone,
// against literals that would otherwise clear the entropy gate.
test("code-aware entropy check: each refusal rule alone", () => {
  const flagged = (content: string) => redact({ text: `const k = "${content}";`, policy: codePolicy }).redactions === 1;
  for (const [content, expected] of [
    ["Zq7xK2mP9vR4tL8wN3bY6cH1", true], // baseline: key alphabet, letters + digits, high entropy
    ["ZqxKmPvRtLwNbYcHaBcDeFgJ", false], // no digit
    ["1234567890+-_=1234567890+-_=", false], // no letter
    ["!Zq7xK2mP9vR4tL8wN3bY6cH1", false], // leading non-key character
    ["Zq7xK2mP9vR4tL8wN3bY6cH1!", false], // trailing non-key character
    ["Zq7xK2mP9.vR4tL8wN3bY6cH1", false], // dotted name
    ["+Zq7xK2mP9.vR4tL8wN3bY6cH1", true], // a dotted SUFFIX is not a dotted name
    ["Zq7xK2mP9.vR4tL8wN3bY6cH1+", true], // a dotted PREFIX is not a dotted name
  ] as const) assert.equal(flagged(content), expected, content);
});

test("a brace placeholder is masked unless the caller asks to keep it", () => {
  assert.ok(redactSecretShapes("login failed: password={pwd}").text.includes("[REDACTED:labeled_secret]"));
  assert.ok(redactLogText("login failed: password={pwd}").includes("[REDACTED:labeled_secret]"));
  const keeping = (text: string) => redact({ text, policy: { keepPlaceholders: true } }).text;
  for (const text of ["login failed: password={pwd}", "set password={pwd}, then retry", "password={user_pwd}&x=1"])
    assert.equal(keeping(text), text);
  for (const text of ["password={hunter2}", "password={pwd}rest", "password={pwd},more"])
    assert.ok(keeping(text).includes("[REDACTED:labeled_secret]"), text);
});
