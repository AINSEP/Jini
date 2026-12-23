import { describe, expect, it } from "vitest";
import { redactSecrets } from "@jini-ai/core/redaction";
import { redactSecretShapes } from "../secrets-only.js";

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
