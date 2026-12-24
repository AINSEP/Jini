import { performance } from "node:perf_hooks";
import { describe, expect, it } from "vitest";
import { redactSecrets } from "@jini-ai/core/redaction";
import { pageSecretRedactionRules, redactPageSecretText, redactSecretShapes } from "../secrets-only.js";

/* None of these values are real credentials. */
const strict = (text: string) => redactSecretShapes({ text, policy: {} });
const keeping = (text: string) => redactSecretShapes({ text, policy: { keepPlaceholders: true } });
const mask = "[REDACTED:labeled_secret]";
const value = "made up value";

describe("a quoted value after `=`", () => {
  it.each([
    ["double", `password="${value}" next`, `password="${mask}" next`],
    ["single", `password='${value}' next`, `password='${mask}' next`],
    ["escaped double", String.raw`password=\"made up value\" next`, `password=\\"${mask}\\" next`],
    ["escaped single", String.raw`password=\'made up value\' next`, `password=\\'${mask}\\' next`],
    ["inner escaped quote", String.raw`password="made \" up" next`, `password="${mask}" next`],
    ["inner doubly escaped quote", String.raw`password=\"made \\\" up\" next`, `password=\\"${mask}\\" next`],
    ["cut line", `password="${value}\nnext line`, `password="${mask}\nnext line`],
    ["cut escaped line", `password=\\"${value}\nnext line`, `password=\\"${mask}\nnext line`],
    ["cut after a backslash", `password="made\\\nnext line`, `password="${mask}\nnext line`],
    ["marker with more text", `password="[REDACTED:credential];more"`, `password="${mask}"`],
    ["prose", 'the token = "name" setting', `the token = "${mask}" setting`],
  ])("masks only the value: %s", (_label, text, expected) => {
    const first = strict(text);
    expect(first).toEqual({ text: expected, redactions: 1 });
    expect(strict(first.text)).toEqual({ text: expected, redactions: 0 });
  });

  it.each([
    `password="${value}" next`, `password='${value}' next`, String.raw`password=\"made up value\" next`,
    `password="${value}\nnext line`, `password=\\"${value}\nnext line`,
  ])("core's error masker hides the same value: %s", text => {
    const masked = redactSecrets({ input: text }, { redactPii: false });
    expect(masked).not.toContain("value");
    expect(masked).toContain("next");
  });

  it.each(['password=""', "password=''", String.raw`password=\"\"`, 'password="', `password="${mask}"`])(
    "leaves %s as it is", text => {
      expect(strict(text)).toEqual({ text, redactions: 0 });
    });

  it.each(['password="{pwd}" next', "password='{user_pwd}'", String.raw`password=\"{pwd}\"`])(
    "keeps a quoted placeholder only on request: %s", text => {
      expect(keeping(text)).toEqual({ text, redactions: 0 });
      expect(strict(text).text).toContain(mask);
    });

  it.each(['password="{hunter2}"', 'password="{pwd} more"', 'password="{pwd}'])(
    "masks what is not a whole bare placeholder: %s", text => {
      expect(keeping(text).text).toContain(mask);
    });
});

describe("a quoted value inside brackets after `=`", () => {
  const made = "abc123def456";
  it.each([
    ["braces", `password={"${made}"} next`, `password={"${mask}"} next`, 1],
    ["single quotes", `password={'${made}'} next`, `password={'${mask}'} next`, 1],
    ["square brackets", `password=["${made}"] next`, `password=["${mask}"] next`, 1],
    ["parentheses", `password=("${made}") next`, `password=("${mask}") next`, 1],
    ["spaces and lines", `password = {\n  "${made}" }`, `password = {\n  "${mask}" }`, 1],
    ["nested", `password={[ ("${made}") ]}`, `password={[ ("${mask}") ]}`, 1],
    ["value with a space", `password={"${value}"} next`, `password={"${mask}"} next`, 1],
    ["camel-case name", `apiKey={"${made}"} dbPassword={'${value}'}`, `apiKey={"${mask}"} dbPassword={'${mask}'}`, 2],
    ["header name", `authorization={"${made}"} next`, `authorization={"${mask}"} next`, 1],
    ["cookie", `cookie={"a=${made}"} next`, `cookie={"${mask}"} next`, 1],
    ["query parameter", `/a?token=["${made}"]&x=1`, `/a?token=["${mask}"]&x=1`, 1],
    ["escaped quotes", `password={\\"${value}\\"} next`, `password={\\"${mask}\\"} next`, 1],
    ["cut value", `password={"${value}\nnext line`, `password={"${mask}\nnext line`, 1],
    ["several strings", `token=["${made}","${value}", 'third1'] next`, `token=["${mask}","${mask}", '${mask}'] next`, 3],
    ["several after an empty one", `token=["", "${made}"]`, `token=["", "${mask}"]`, 1],
    ["several camel-case", `apiKey=("${made}", "${value}")`, `apiKey=("${mask}", "${mask}")`, 2],
    ["several escaped", `token=[\\"${made}\\",\\"${value}\\"]`, `token=[\\"${mask}\\",\\"${mask}\\"]`, 2],
    ["several, last cut", `token=["${made}","${value}\nnext`, `token=["${mask}","${mask}\nnext`, 2],
    ["deep indent", `password={\n${" ".repeat(20)}"${made}"}`, `password={\n${" ".repeat(20)}"${mask}"}`, 1],
    ["indented list", `token = [\n        "${made}",\n        "${value}"\n]`, `token = [\n        "${mask}",\n        "${mask}"\n]`, 2],
    ["wide comma", `token=["${made}"${" ".repeat(40)},${" ".repeat(40)}"${value}"]`,
      `token=["${mask}"${" ".repeat(40)},${" ".repeat(40)}"${mask}"]`, 2],
    ["indented JSON list", `{"token": [\n          "${made}",\n          "${value}"]}`,
      `{"token": [\n          "${mask}",\n          "${mask}"]}`, 2],
    ["far from the separator", `password=${" ".repeat(20)}{"${made}"}`, `password=${" ".repeat(20)}{"${mask}"}`, 1],
    ["colon", `password: ["${made}"] next`, `password: ["${mask}"] next`, 1],
    ["JSON key", `{"password":["${made}"]}`, `{"password":["${mask}"]}`, 1],
    ["colon camel-case", `apiKey: ("${made}") dbPassword: {"${value}"}`, `apiKey: ("${mask}") dbPassword: {"${mask}"}`, 2],
    ["colon validation text", '{"password":["This field is required."]}', `{"password":["${mask}"]}`, 1],
    ["colon validation list", 'password: ["This field is required."]', `password: ["${mask}"]`, 1],
    ["header with a colon", `authorization: ["${made}"] next`, `authorization: ["${mask}"] next`, 1],
    ["header key", `{"x-api-key":["${made}"]}`, `{"x-api-key":["${mask}"]}`, 1],
    ["cookie list", `cookie: ["a=${made}"] next`, `cookie: ["${mask}"] next`, 1],
    ["set-cookie JSON", `{"set-cookie":["sid=${made}; Path=/; HttpOnly","csrf=${made}; Path=/"]}`,
      `{"set-cookie":["${mask}","${mask}"]}`, 2],
    ["set-cookie inspected", `'set-cookie': [ 'sid=${made}; Path=/' ]`, `'set-cookie': [ '${mask}' ]`, 1],
    ["set-cookie string", `{"set-cookie":"sid=${made}; Path=/"}`, `{"set-cookie":"${mask}"}`, 1],
    ["cookie string", `{"cookie":"sid=${made}"}`, `{"cookie":"${mask}"}`, 1],
    ["cookie inspected", `cookie: 'sid=${made}'`, `cookie: '${mask}'`, 1],
  ] as const)("masks the strings and keeps the wrapping: %s", (_label, text, expected, redactions) => {
    for (const run of [strict, keeping]) {
      expect(run(text)).toEqual({ text: expected, redactions });
      expect(run(expected)).toEqual({ text: expected, redactions: 0 });
    }
    expect(redactPageSecretText({ text, rules: pageSecretRedactionRules() })).toBe(expected);
  });

  it.each([
    `password={"${made}"}`, `token=["${made}","${value}"]`, `password: ["${made}"]`, `{"token": [\n          "${made}",\n          "${value}"]}`,
  ])("core's error masker hides the same values: %s", text => {
    const masked = redactSecrets({ input: text }, { redactPii: false });
    expect(masked).not.toContain(made);
    expect(masked).not.toContain("value");
  });

  it.each([`Authorization: ["Bearer ${made}xyz99"]`, `{"authorization":["Bearer ${made}xyz99"]}`])(
    "masks a listed header value with a scheme: %s", text => {
      for (const run of [strict, keeping]) {
        const first = run(text);
        expect(first.text).not.toContain(made);
        expect(run(first.text)).toEqual({ text: first.text, redactions: 0 });
      }
    });

  it.each([
    '{"password":{"type":"string"}}', 'password={"type":"string","minLength":8}', 'token === "x"', "if (password == null)", 'password={""}',
  ])("leaves %s as it is", text => {
    expect(strict(text)).toEqual({ text, redactions: 0 });
  });

  it.each(["password={pwd}", 'password="{pwd}"', "password={value}", 'password={"{pwd}"}', "password=['{user_pwd}']"])(
    "keeps a placeholder on request: %s", text => {
      expect(keeping(text)).toEqual({ text, redactions: 0 });
    });
});

describe("an unquoted value that ends at a quote", () => {
  it.each([
    [`password={String("x9")} next`, `password=${mask})} next`],
    [`password={value:"x9 y9"} next`, `password=${mask}} next`],
    [`password=<"x9"> next`, `password=${mask}> next`],
    [`password=b"x9 y9" next`, `password=${mask} next`],
    [`password=f'x9' next`, `password=${mask} next`],
    [`password=@"x9" next`, `password=${mask} next`],
    [`password={String('x9')}`, `password=${mask})}`],
    [`password={String(\\"x9\\")}`, `password=${mask})}`],
    [`password={String("x9\nnext line`, `password=${mask}\nnext line`],
    [`apiKey=String("x9") next`, `apiKey=${mask}) next`],
    [`password: getSecretValue("x9") next`, `password: ${mask}) next`],
    [`cookie=String("x9")`, `cookie=[REDACTED:auth_header])`],
    [`authorization=String("x9")`, `authorization=[REDACTED:auth_header])`],
    [`/a?token=String("x9")`, `/a?token=${mask})`],
  ])("leaves no readable string beside the marker: %s", (text, expected) => {
    for (const run of [strict, keeping]) {
      const first = run(text);
      expect(first.text).toBe(expected);
      expect(run(expected)).toEqual({ text: expected, redactions: 0 });
    }
    expect(redactPageSecretText({ text, rules: pageSecretRedactionRules() })).toBe(expected);
  });

  it.each([
    [`curl -d "password=hunter2" --data "a"`, `curl -d "password=${mask}" --data "a"`],
    [`{"url":"/a?token=abc123","id":"row"}`, `{"url":"/a?token=${mask}","id":"row"}`],
    [`'password=hunter2' next 'x'`, `'password=${mask}' next 'x'`],
    [`-d "token=YWJjZGVmZw==" --data "a"`, `-d "token=${mask}" --data "a"`],
  ])("keeps the text after a closing quote: %s", (text, expected) => {
    expect(strict(text).text).toBe(expected);
  });
});

describe("values only strict masking takes", () => {
  const hex = "3f9c2a7d4b1e8c6a5d0f9e2b7c4a1d8e";
  const signed = "[REDACTED:signed_query]";
  it.each([
    [`https://x.test/a?X-Amz-Signature=${hex}&x=1`, `https://x.test/a?X-Amz-Signature=${signed}&x=1`],
    [`https://x.test/a?x=1&X-Goog-Signature=${hex} next`, `https://x.test/a?x=1&X-Goog-Signature=${signed} next`],
    [`key=${hex} next`, `key=${mask} next`],
    [`key="${hex}" next`, `key="${mask}" next`],
    [`key={"${hex}"} next`, `key={"${mask}"} next`],
  ])("masks %s", (text, expected) => {
    expect(strict(text)).toEqual({ text: expected, redactions: 1 });
    expect(strict(expected)).toEqual({ text: expected, redactions: 0 });
    expect(redactPageSecretText({ text, rules: pageSecretRedactionRules() })).toBe(expected);
    expect(keeping(text)).toEqual({ text, redactions: 0 });
  });

  it.each(["key=row-12 next", `cache_key=${hex}`, "/a?sig=[REDACTED:labeled_secret]"])("leaves %s as it is", text => {
    expect(strict(text)).toEqual({ text, redactions: 0 });
  });
});

describe("cost on hostile text", () => {
  const SIZE = 200_000;
  const fill = (unit: string): string => unit.repeat(Math.ceil(SIZE / unit.length)).slice(0, SIZE);
  const fastest = (text: string): number => Math.min(...[1, 2, 3].map(() => {
    const start = performance.now();
    strict(text);
    return performance.now() - start;
  }));

  it.each(["password={", "password=[ [ [", '{ "', 'password={"', '","', 'password=["a",', "a\\\\\",", " ",
    `password=[${" ".repeat(64)}`, `", ${" ".repeat(64)}`, `password=${" ".repeat(64)}`, 'password=a("', 'password=a:"\\'])(
    "costs about as much as plain text of the same length: %j", unit => {
      const hostile = fill(unit);
      expect(fastest(hostile) / fastest("plain words ".repeat(SIZE / 12))).toBeLessThan(40);
    }, 60_000);

  it("costs about as much for brackets and spaces after one label", () => {
    expect(fastest(`password=${fill("[ ")}`) / fastest("plain words ".repeat(SIZE / 12))).toBeLessThan(40);
  }, 60_000);
});
