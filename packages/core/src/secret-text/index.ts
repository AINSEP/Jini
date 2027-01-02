/**
 * @file The secret-only text policy: masks credential values and nothing else. `@jini-ai/observability`
 * adds the code-aware scan, which needs a tokenizer, over these same rules.
 */
export type { BuiltInRule, PageRule, RedactionPolicy, RedactionRule, SecretRedaction } from "./types.js";
export {
  applyRedactionRules, CODE_VENDOR_RULES, pageSecretRedactionRules, redactPageSecretText, redactRequestCredentials,
  redactSecretText, shannonEntropy, strictRedactionRules,
} from "./rules.js";
