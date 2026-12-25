import { describe, expect, it } from "vitest";
import { redactSecretShapes } from "../secrets-only.js";

// Made-up values built at runtime; no real-length literal sits in this file.
const value = "abc123".repeat(4);
const second = "Zy9".repeat(4);
const MASK = "[REDACTED:labeled_secret]";
const AUTH = "[REDACTED:auth_header]";
const strict = (text: string) => redactSecretShapes({ text, policy: {} }).text;

describe("redactSecretShapes: lists and objects under a secret name", () => {
  it.each([
    [`password=[["${value}", "${second}"]]`, `password=[["${MASK}", "${MASK}"]]`],
    [`[password=[["${value}"], "${second}"], "ordinary"]`, `[password=[["${MASK}"], "${MASK}"], "ordinary"]`],
    [`password=[["${value}", "${second}\nnext line`, `password=[["${MASK}", "${MASK}\nnext line`],
    [`password: [1, "${value}"]`, `password: [1, "${MASK}"]`],
    [`password=[${value}, "${second}"]`, `password=${MASK}, "${MASK}"]`],
    [`rawHeaders: ['Cookie', 'sid=${value}', 'Host', 'example.test']`, `rawHeaders: ['Cookie', '${AUTH}', 'Host', 'example.test']`],
    [`["authorization", "Bearer ${value}"]`, `["authorization", "Bearer ${AUTH}"]`],
    [`Authorization: "Bearer ${value}"`, `Authorization: "Bearer ${AUTH}"`],
    [`Authorization: Token token="${value}"`, `Authorization: Token ${AUTH}"${MASK}"`],
    [`headers["cookie"] = ["sid=${value}", "t=${second}"]`, `headers["cookie"] = ["${MASK}", "${MASK}"]`],
    [`{"password": {"current": "${value}", "previous": "${second}"}}`, `{"password": {"current": "${MASK}", "previous": "${MASK}"}}`],
    [`{"password":{"outer":{"inner":{"value":"{${value}"}},"other":"${second}"},"public":"keep"}`,
      `{"password":{"outer":{"inner":{"value":"${MASK}"}},"other":"${MASK}"},"public":"keep"}`],
    // Serialized once more, as inside a log line: the closing escape must survive.
    [JSON.stringify({ message: `Authorization: "Bearer ${value}"` }), JSON.stringify({ message: `Authorization: "Bearer ${AUTH}"` })],
  ])("masks every value in %s", (input, expected) => {
    expect(strict(input)).toBe(expected);
  });

  it.each([
    `{"password": {"type": "string", "description": "The password"}}`,
    "redact: ['authorization', 'cookie', 'set-cookie']",
    `"Authorization": "Bearer " + token`,
  ])("keeps %s readable", (text) => {
    expect(strict(text)).toBe(text);
  });

  it("masks past ten thousand strings in one list", () => {
    const list = `password=[${Array.from({ length: 10_050 }, () => `"${value}"`).join(",")}]`;
    expect(strict(list)).not.toContain(value);
  });

  it("stays quick on many unclosed lists on one line", () => {
    const text = 'password: [["password: [[", '.repeat(4_000);
    const started = performance.now();
    strict(text);
    // Quadratic matching takes several seconds here; linear matching takes well under one.
    expect(performance.now() - started).toBeLessThan(3_000);
  });
});
