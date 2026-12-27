import { describe, expect, it } from "vitest";
import { redactSecretShapes, type RedactionRule } from "../secrets-only.js";

/*
 * None of these strings are real credentials: every secret-shaped value is assembled at runtime
 * (`.repeat`) so no real-length literal sits in this file.
 */
const value = "abc123".repeat(4);
const half = "Zy9".repeat(4);
const strict = (text: string) => redactSecretShapes({ text, policy: {} });
const code = (text: string, additionalRules: readonly RedactionRule[] = []) =>
  redactSecretShapes({ text, policy: { codeAware: true, additionalRules } });

describe("redactSecretShapes — header, vendor and query rules", () => {
  it("redacts every Digest parameter while preserving the header, scheme and following diagnostic", () => {
    const text = 'Proxy-Authorization: Digest username="fixture-user", realm=example, nonce=\'fixture-nonce\', response="fixture-response"\nconnect ECONNREFUSED 10.0.4.7:443';
    const expected = 'Proxy-Authorization: Digest [REDACTED:auth_header]\nconnect ECONNREFUSED 10.0.4.7:443';
    expect(strict(text)).toEqual({ text: expected, redactions: 1 });
    expect(strict(expected)).toEqual({ text: expected, redactions: 0 });
  });

  it("replaces a whole Cookie header value list, including every following attribute", () => {
    expect(strict(`Cookie: session=${value}; theme=dark`)).toEqual({ text: "Cookie: [REDACTED:auth_header]", redactions: 1 });
    expect(strict(`set-cookie=${value}`)).toEqual({ text: "set-cookie=[REDACTED:auth_header]", redactions: 1 });
  });

  it("replaces a Google 'AQ.' API key", () => {
    expect(strict(`key AQ.${half}${half}`)).toEqual({ text: "key [REDACTED:google_api_key]", redactions: 1 });
  });

  it("replaces credential-named query parameters but keeps the rest of the query", () => {
    expect(strict(`GET /cb?access_token=${value}&x=1`)).toEqual({ text: "GET /cb?access_token=[REDACTED:labeled_secret]&x=1", redactions: 1 });
    expect(strict(`https://x.example/cb?sig=${value}`).text).toBe("https://x.example/cb?sig=[REDACTED:labeled_secret]");
  });
});

describe("redactSecretShapes — vendorOnly policy", () => {
  it("applies caller additionalRules alongside the vendor rules", () => {
    const additionalRules: readonly RedactionRule[] = [{ kind: "custom", pattern: /ab_x{20,}/g, replacement: () => "[REDACTED:custom]" }];
    const input = `id ab_${"x".repeat(20)}`;
    expect(redactSecretShapes({ text: input, policy: { vendorOnly: true, additionalRules } })).toEqual({ text: "id [REDACTED:custom]", redactions: 1 });
    expect(redactSecretShapes({ text: input, policy: { vendorOnly: true } })).toEqual({ text: input, redactions: 0 });
  });
});

describe("redactSecretShapes — code-aware static escape decoding", () => {
  // Classification runs on the decoded literal, so an escape cannot be used to split a key shape.
  it("drops an out-of-range \\u{...} escape when classifying, so the joined halves are seen as one key", () => {
    expect(code(`x("AQ.${half}\\u{110000}${half}");`)).toEqual({ text: 'x("[REDACTED:google_api_key]");', redactions: 1 });
  });

  it("decodes an in-range \\u{...} escape to its code point, which here breaks the key shape", () => {
    const input = `x("AQ.${half}\\u{10FFFF}${half}");`;
    expect(code(input)).toEqual({ text: input, redactions: 0 });
  });

  it("treats a backslash-newline line continuation as nothing", () => {
    expect(code(`x("AQ.${half}\\\n${half}");`)).toEqual({ text: 'x("[REDACTED:google_api_key]");', redactions: 1 });
  });

  it("decodes an unknown single-character escape to the character itself, but a known one to its control character", () => {
    expect(code(`x("AQ.${half}\\q${half}");`)).toEqual({ text: 'x("[REDACTED:google_api_key]");', redactions: 1 });
    const newlineSplit = `x("AQ.${half}\\n${half}");`;
    expect(code(newlineSplit)).toEqual({ text: newlineSplit, redactions: 0 });
  });

  it("falls back to a generic marker when a caller rule redacts an escaped literal without emitting one", () => {
    const additionalRules: readonly RedactionRule[] = [{ kind: "custom", pattern: /ab_x{20,}/g, replacement: () => "***" }];
    expect(code(`const k = "\\x61b_${"x".repeat(20)}";`, additionalRules)).toEqual({ text: 'const k = "[REDACTED:escaped_secret]";', redactions: 1 });
  });

  it("applies a caller's pattern from the start on every call and leaves the pattern as it was", () => {
    const pattern = /ab_x{20,}/g;
    pattern.lastIndex = 5;
    const additionalRules: readonly RedactionRule[] = [{ kind: "custom", pattern, replacement: () => "***" }];
    const text = `ab_${"x".repeat(20)} then ab_${"x".repeat(20)}`;
    for (const _call of [1, 2]) {
      expect(redactSecretShapes({ text, policy: { additionalRules } })).toEqual({ text: "*** then ***", redactions: 2 });
    }
    expect(pattern.lastIndex).toBe(5);
  });
});

it.each([
  ['session=short', 'session=[REDACTED:labeled_secret]'],
  ['session: short', 'session: [REDACTED:labeled_secret]'],
  ['Training session: 5 sets', 'Training session: [REDACTED:labeled_secret] sets'],
  ['session: morning', 'session: [REDACTED:labeled_secret]'],
  ['session: telecommunications', 'session: [REDACTED:labeled_secret]'],
  ['session: 1234567890123456', 'session: [REDACTED:labeled_secret]'],
  [`session=${value}`, 'session=[REDACTED:labeled_secret]'],
  [`session: "${value}"`, 'session: "[REDACTED:labeled_secret]"'],
  ['{"session":"short"}', '{"session":"[REDACTED:labeled_secret]"}'],
  ['sessionid=short', 'sessionid=[REDACTED:labeled_secret]'],
  ['session_id=short', 'session_id=[REDACTED:labeled_secret]'],
  ['sessionId=short', 'sessionId=[REDACTED:labeled_secret]'],
  ['"session_id"="two words"', '"session_id"="[REDACTED:labeled_secret]"'],
  ['{"sessionId":"two words","status":"ok"}', '{"sessionId":"[REDACTED:labeled_secret]","status":"ok"}'],
  [String.raw`\"session\":\"two words\"`, String.raw`\"session\":\"[REDACTED:labeled_secret]\"`],
  ['desk-1 task-2 risk-free task-session=notes', 'desk-1 task-2 risk-free task-session=[REDACTED:labeled_secret]'],
  ['session=abc123 cookie: xyz', 'session=[REDACTED:labeled_secret] cookie: [REDACTED:auth_header]'],
  ['Request failed desk-1 session="fixture value"', 'Request failed desk-1 session="[REDACTED:labeled_secret]"'],
  ["my_session='a b' x-session: c mySession=d", "my_session='[REDACTED:labeled_secret]' x-session: [REDACTED:labeled_secret] mySession=[REDACTED:labeled_secret]"],
  ['session="cut off value', 'session="[REDACTED:labeled_secret]'],
  ["session='cut off value", "session='[REDACTED:labeled_secret]"],
  ['{"user_session":"abc"}', '{"user_session":"[REDACTED:labeled_secret]"}'],
  ['desk-1 risk-assessment-report task-runner-9000', 'desk-1 risk-assessment-report task-runner-9000'],
  ['the session expired; sessions: 3, sessionStorage is full', 'the session expired; sessions: 3, sessionStorage is full'],
  ['const session = await getSession(req)', 'const session = await getSession(req)'],
])('recognises explicit session labels %#', (text, expected) => {
  const masked = text === expected ? 0 : expected.split("[REDACTED:").length - 1;
  expect(strict(text)).toEqual({ text: expected, redactions: masked });
  expect(strict(expected)).toEqual({ text: expected, redactions: 0 });
});

// Synthetic value. A session name must not consume the next label and expose what it introduces.
it.each(['api_key:', 'password:', 'token:', 'dbPassword:', 'client secret:', 'session:', 'headers.apiKey ='])(
  'still masks the value of a label that follows a session name %#', label => {
    for (const keepPlaceholders of [false, true]) {
      const text = `user_session: ${label} abcd1234efgh5678`;
      expect(redactSecretShapes({ text, policy: { keepPlaceholders } }).text).not.toContain('abcd1234');
    }
  },
);
