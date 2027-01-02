/** Redaction and secret-pattern vocabulary without the core composition/tool barrel. */
export { createStreamingRedactor, type StreamingRedactor, type StreamingRedactionOptions } from './redaction-stream.js';
export { redactSecrets, redactSecretsWithCounts, redactValue, redactCardNumbers, redactCreditCardsWithCounts, redactStandaloneCardNumbers } from './redact.js';
export { redactSecretsInTurns, redactValueInTurns, type TurnedRedactionOptions } from './redaction-turns.js';
export {
  SECRET_SHAPE_PATTERNS, PEM_PATTERN_NAME, createPrivateKeyLineRedactor,
  type SecretShapePattern,
} from './secret-shapes.js';
export {
  GENERATED_MARKER_RE, LABELED_SECRET_RE, OPAQUE_TOKEN_RE, NON_SECRET_TOKEN_RE, SIGNED_QUERY_RE, VALUE_OPENERS,
  type SecretRedactionPattern, type SecretRedactionOptions,
} from './redaction-patterns.js';
export {
  PRIVATE_KEY_RULE, VENDOR_KEY_RULES, DOTTED_VENDOR_KEY_RULES, redactVendorKeys, type VendorKeyRule,
} from './redaction-vendor-keys.js';
export * from './failure-record.js';
export {
  exportSafeHost, exportSafeModel, exportSafeName, exportSafeRequestName, exportSafeRoute, type ExportNameOptions,
} from './redaction-export-names.js';
export { keepTextStart, keepTextEnd, dropBrokenStart } from './redaction-cut.js';
export { redactOutboundError, redactOutboundUrl } from './redaction-outbound.js';
export { redactDiagnosticDetail } from './diagnostic-redaction.js';
export { withoutKey } from './redaction-typed-key.js';
export {
  redactErrorText, redactThrownText, type ErrorTextRedactionOptions, type RedactedThrownText, type ThrownTextOptions,
} from './redaction-error-text.js';
export { withPrivateCause, errorChain, thrownCauses, thrownMessages, thrownOwnStack, thrownStack, type LinkedError } from './redaction-error-chain.js';
