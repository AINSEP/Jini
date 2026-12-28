import jsTokens from "js-tokens";
import { expect, test, vi } from "vitest";
import { redactSecretShapes } from "../secrets-only.js";

vi.mock("js-tokens", { spy: true });

test.each([
  ["const result = a < b ? 'first' : 'second';", 1],
  ["const result = <span>ready</span>;", 2],
] as const)("uses only the necessary tokenizer passes for %s", (text, passes) => {
  vi.mocked(jsTokens).mockClear();
  expect(redactSecretShapes({ text, policy: { codeAware: true } })).toEqual({ text, redactions: 0 });
  expect(jsTokens).toHaveBeenCalledTimes(passes);
});

test("every copy of a repeated literal is masked and counted, and repeated plain strings stay", () => {
  const source = `const a = 'plain words'; const password = 'hunter2hunter2'; const b = 'plain words';\n` +
    `const secret = 'hunter2hunter2'; const c = 'hunter2hunter2';`;
  expect(redactSecretShapes({ text: source, policy: { codeAware: true } })).toEqual({
    text: `const a = 'plain words'; const password = '[REDACTED:labeled_secret]'; const b = 'plain words';\n` +
      `const secret = '[REDACTED:labeled_secret]'; const c = 'hunter2hunter2';`,
    redactions: 2,
  });
});
