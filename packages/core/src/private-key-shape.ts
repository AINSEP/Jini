/**
 * What counts as a private key after a BEGIN line. A block with an END line of the same key type is
 * masked whole. Without one, only the key-like content after the header is masked, so prose that
 * merely mentions the header keeps the rest of its text. Sources, not RegExps, so they compose and
 * can be sent to a page script.
 */

/** A base64 character, including the `\/` JSON writes for a slash. */
export const KEY_CHAR = String.raw`(?:[A-Za-z0-9+\/=]|\\\/)`;

/** The divider signs a file view or search prints after a line number. */
const LINE_DIVIDER = String.raw`(?:[\t→|│:]|-(?=-----END )|-(?!----))`;

/** The number and divider that file views and searches print before a line: `12<tab>`, `12→`, `12 | `,
 * `12:` or `12-`. The dash may also stand right before an END line. Two or more spaces also divide (a
 * tab copied from a terminal): they are only looked at, and left to `KEY_SEPARATOR`, which takes spaces
 * itself. Taking them here too would give each line many ways to match, and backtracking would blow up.
 * One space divides too (`12 `, as vim and `less -N` print it) and is looked at the same way, unless
 * another divider follows: that would again be a second way to match. */
export const LINE_NUMBER = String.raw`[ \t]*\d{1,20}(?:(?= (?!${LINE_DIVIDER}))| ?${LINE_DIVIDER})`;

/** What may sit between key lines: space, quoting and comment marks, literal `\n` escapes, line
 * numbers and placeholders such as `...` or `<body>`. */
export const KEY_SEPARATOR = separator('');

/** `KEY_SEPARATOR`, with a condition on what a placeholder may hold. */
function separator(tagGuard: string): string {
  return String.raw`(?:(?:\n|\\+n)${LINE_NUMBER}|[\s"'\x60,>|#*;.…]|\\+[nrt"]|<${tagGuard}[^<>\r\n]{0,80}>|\+(?=[ \t])|\/\/(?=[ \t])|-(?!----))*`;
}

export const KEY_HEADER_NAMES: readonly string[] = ['Proc-Type', 'DEK-Info', 'Version', 'Comment', 'Charset', 'Hash', 'MessageID', 'Subject'];

/**
 * One key line: a PEM header line, another END line, or base64. Short base64 counts only when its
 * line ends there, so that a sentence after a mention is not taken for key text; a DER or OpenSSH
 * start counts wherever it is.
 * @param required `end`: whether the end of the text may close a line (false while streaming).
 */
export function keyUnit({ end }: { end: boolean }, _optional: Record<string, never> = {}): string {
  const atEnd = end ? '|$' : '';
  const headerLine = String.raw`(?:${KEY_HEADER_NAMES.join('|')})[ \t]*:[^\r\n\\"']*(?=[\r\n\\"']${atEnd})`;
  const endLine = String.raw`-----END [A-Z ]*-----`;
  const closes = String.raw`(?=[ \t]*(?:[\r\n"'\x60…]|\\(?=[^\/])|\.\.|-----${atEnd}))`;
  const boundary = end ? '' : `(?!$)`;
  const base64 = String.raw`(?:(?:MI|MH|MC|b3Bl)${KEY_CHAR}*(?!${KEY_CHAR})${boundary}|${KEY_CHAR}{16,}(?!${KEY_CHAR})${boundary}|${KEY_CHAR}+${closes})`;
  // A cut-off key is often written with an ellipsis; it goes with the key.
  return String.raw`(?:${headerLine}|${endLine}|${base64}(?:\.\.\.|…)?)`;
}

const HEADER = String.raw`-----BEGIN ([A-Z ]*)PRIVATE KEY-----`;
const HEADER_SHAPE = String.raw`-----BEGIN [A-Z ]*PRIVATE KEY-----`;
// The END search stops at another BEGIN line: an earlier mention must not reach into a later block.
const BEFORE_NEXT_HEADER = String.raw`(?:(?!${HEADER_SHAPE})[\s\S])*?`;
const WHOLE_BLOCK = String.raw`${BEFORE_NEXT_HEADER}-----END \1PRIVATE KEY-----`;

// A header line or a placeholder can quote the BEGIN line of a later whole block. A cut-off match takes
// that block, and the rest of its END line, with it; otherwise it could stop partway into the block and
// leave the rest unmasked.
/** A later BEGIN line with its own END line. `group` names its key type and must be unique. */
function laterBlock(group: string): string {
  return String.raw`-----BEGIN (?<${group}>[A-Z ]*)PRIVATE KEY-----${BEFORE_NEXT_HEADER}-----END \k<${group}>PRIVATE KEY-----`;
}
const QUOTED_BLOCK = String.raw`(?:(?:${KEY_HEADER_NAMES.join('|')})[ \t]*:[^\r\n\\"']*?|<[^<>\r\n]{0,80}?)${laterBlock('quoted')}(?:\\\/|[^\r\n\\"'])*`;
// A placeholder that quotes such a block is left for `QUOTED_BLOCK` rather than skipped as a separator.

// Skipping a wrapped BEGIN as a separator makes each header try every later placeholder
// when no key body follows. Stop at the next header even when it is inside a placeholder.
const CUT_OFF_SEPARATOR = separator(String.raw`(?![^<>\r\n]{0,80}?${HEADER_SHAPE})`);
const KEY_UNIT = keyUnit({ end: true });
// An earlier BEGIN can still mask content after a wrapped header with a caption. Match the
// wrapper with its first key unit explicitly, so a bare mention cannot bridge two headers.
const QUOTED_CUT_OFF = String.raw`<(?=[^<>\r\n]{0,80}>)[^<>\r\n]{0,80}?${HEADER_SHAPE}[^<>\r\n]{0,80}>${CUT_OFF_SEPARATOR}${KEY_UNIT}`;
// When several wrappers are adjacent, the last one can start its own cut-off key. Skip its
// caption only when this BEGIN is actually inside angle brackets.
const WRAPPED_HEADER_TAIL = String.raw`(?<=<[^<>\r\n]{0,80}${HEADER_SHAPE})[^<>\r\n]{0,80}>`;

// Matches a full PEM block, including a truncated one with no `-----END-----` line (the
// `$` alternative, key-like content only). `\1` backreferences the captured key type (e.g. "RSA ") so a
// "BEGIN RSA PRIVATE KEY" block cannot be closed by an unrelated "END EC PRIVATE KEY" line.
export const PRIVATE_KEY_BLOCK_SOURCE = `${HEADER}(?:${WHOLE_BLOCK}|(?:${WRAPPED_HEADER_TAIL})?(?:${CUT_OFF_SEPARATOR}(?:${QUOTED_BLOCK}|${QUOTED_CUT_OFF}|${KEY_UNIT}))+)`;
