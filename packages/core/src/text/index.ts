export { sanitizeUntrustedText, stripControlSequences } from './sanitize-untrusted-text.js';
export type { SanitizeTextOptions } from './sanitize-untrusted-text.js';
export { escapeHtml, escapeXml, escapeRegExp } from "./escape.js";
export type { EscapeMarkupOptions } from "./escape.js";
export { isSafeLinkHref, SAFE_LINK_HREF } from './safe-link-href.js';
export { trimChars, trimCharsEnd, trimCharsStart } from "../primitives/trim-chars.js";
export { captureLineTail } from "./line-tail.js";
export { prettifyHtml } from "./prettify-html.js";
export { detectUnicodeEncoding } from './text-encoding.js';
export type { UnicodeTextEncoding } from './text-encoding.js';
export { parseDescriptorI18n } from "./descriptor-i18n.js";
export type { DescriptorI18n } from "./descriptor-i18n.js";
export { createDictionaryTranslator, createStandaloneTranslate } from './dictionary-translator.js';
export type { Translate, DictionaryTranslator, LocaleDictionary } from './dictionary-translator.js';
export { mergeLocaleOverlays } from './merge-locale-overlays.js';
export { interpolate, splitOnPlaceholders, pickPlural, localeEntry } from './template-i18n.js';
export { formatTimestamp, formatRelativeMinutesAgo } from './format-timestamp.js';
export { resolveActiveTabId } from './resolve-active-tab-id.js';
export { isAbortError } from './is-abort-error.js';
export { extensionForMimeType } from './mime.js';
export { formatByteSize } from './format-byte-size.js';
export { formatByteLimit } from '../primitives/byte-limit.js';
export type { FormatByteSizeOptions } from './format-byte-size.js';
export { describeUploadOverLimit } from './upload-limit-message.js';
export { isSafeUploadRelativePath, UNSAFE_UPLOAD_PATH_MESSAGE } from './upload-relative-path.js';
export { createTaggedTextSuppressor, emitWithTextSuppressor, possibleTagStart, MAX_CANDIDATE_LENGTH } from './tagged-text-suppression.js';
export type { TaggedTextMatchers, TaggedTextSuppressor, ArtifactTextSuppressor, ArtifactTextSuppressorStats, StreamTextEvent, StreamEventSink } from './tagged-text-suppression.js';
export type { MergedLocaleDictionary } from './merge-locale-overlays.js';
export { redactOAuthUrls } from './redact-urls.js';
export {
  TABLE_CELL_TITLE_MIN_LENGTH, TABLE_COLUMN_MAX_PADDED_FRACTION_DIGITS, formatTableNumber, isEmptyCellText, isNumericCellText,
  numericTextColumns, tableCellTitle, tableColumnFractionDigits,
} from './table-cells.js';
export { DATA_TABLE_STYLES } from './data-table-styles.generated.js';
export { interpolateTranslation, translateKey } from './translation-interpolation.js';
