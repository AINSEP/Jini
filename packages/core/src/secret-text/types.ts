/** One (text in, text + count out) redaction pass. `redactions` is the number of values blanked —
 *  zero for text with nothing secret-shaped in it. */
export interface SecretRedaction {
  readonly text: string;
  readonly redactions: number;
}

/** One ordered rule: a global pattern and how to rebuild its replacement from the match's capture
 *  groups. Private — callers only ever see {@link redactSecretShapes}'s aggregate result. */
export interface RedactionRule {
  readonly kind: string;
  readonly pattern: RegExp;
  readonly replacement: (required: { match: readonly (string | undefined)[] }) => string;
}

/** Built-in rules use capture templates so the strict policy can cross a page boundary as data.
 * A rule with `within` runs only inside that pattern's matches. A rule with `needs` can only match text
 * that pattern matches, so rules sharing one are skipped after a single failed search. */
export type BuiltInRule = Omit<RedactionRule, "replacement"> & {
  readonly replacement: string; readonly within?: RegExp; readonly needs?: RegExp;
};
export type PagePattern = { readonly source: string; readonly flags: string };
export type PageRule = PagePattern & { readonly replacement: string; readonly within?: PagePattern };

export interface RedactionPolicy {
  /** Rules for caller-owned formats, applied after vendor/JWT rules and before bearer/labeled rules. Must be idempotent. */
  readonly additionalRules?: readonly RedactionRule[];
  /** Opt in only for code-file share scans; logs and arbitrary content must stay strict. */
  readonly codeAware?: boolean;
  /** Opt in only for content-addressed plugin package files: public code, docs and manifests whose
   *  field labels ("API token": "Token de API") and placeholders (`Authorization: Bearer <API_KEY>`)
   *  are not owner secrets. Applies vendor key formats, PEM, JWT and `additionalRules` only. */
  readonly vendorOnly?: boolean;
  /** Require whole identifiers for fixed-width access key IDs in chat. Diagnostic scans still
   * mask these shapes inside larger strings, where they may be concatenated with other fields. */
  readonly wholeAccessKeyIds?: boolean;
  /** Opt in only for text a person reads back as they wrote it: a bare `password={pwd}` template,
   *  quoted or not, stays. Logs, saved errors and exports stay strict. Applies to the default scan only. */
  readonly keepPlaceholders?: boolean;
  /** Use prose-aware labels for conversational text. */
  readonly preserveProse?: boolean;
}
