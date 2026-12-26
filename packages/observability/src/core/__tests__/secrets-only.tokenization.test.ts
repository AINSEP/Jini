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
