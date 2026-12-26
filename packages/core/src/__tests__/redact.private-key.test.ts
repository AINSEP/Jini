import { describe, expect, it } from 'vitest';
import { redactSecrets } from '../redact.js';
import { createStreamingRedactor } from '../redaction-stream.js';
import { redactVendorKeys } from '../redaction-vendor-keys.js';
import { createPrivateKeyLineRedactor } from '../secret-shapes.js';

const BEGIN = '-----BEGIN ' + 'PRIVATE KEY-----';
const END = '-----END ' + 'PRIVATE KEY-----';
const body = 'MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQ';
const tail = 'q3F9zLp0Xw==';

const mentions = [
  `${BEGIN} is the header line. More text follows.`,
  `Paste the \`${BEGIN}\` line, then the body.`,
  `Look for ${BEGIN}\nand then check the permissions.`,
  `${BEGIN}\n...\nrest of the reply`,
  `const pem = "${BEGIN}\\n...\\n" // yours goes here`,
  `${BEGIN}\n<your key here>\nrest of the reply`,
  `${BEGIN}\n2: Paste the body here.\n3: Save the file.`,
  `${BEGIN}\n2  Paste the body here.\n3  Save the file.`,
  `${BEGIN}\n2 Paste the body here.\n3 Save the file.`,
];

// [text up to and including the last key character, text that must survive]
const forms: readonly (readonly [string, string])[] = [
  [`${BEGIN}${body}`, ''],
  [`${BEGIN}\n${body}\n${tail}`, '\n\nThanks for reading this.'],
  [`${BEGIN}\r\n\r\n${body}\r\n${tail}`, '\r\n\r\nThanks for reading this.'],
  [`${BEGIN}\\n${body}\\n${tail}`, '\\n"} and that was it.'],
  [`${BEGIN}\nProc-Type: 4,ENCRYPTED\nDEK-Info: AES-128-CBC,AB12\n\n${body}`, '\nand then this.'],
  [`${BEGIN}\n  > ${body}\n  > ${tail}`, '\n  > and a quoted sentence.'],
  [`${BEGIN}\\n" +\n  "${body}`, '\\n";\nconst other = 1;'],
  [`${BEGIN}\n${body}\n-----END EC PRIVATE KEY-----\n${tail}`, '\nand then this.'],
  // Cut-off keys as file views and searches print them, with line numbers.
  [`${BEGIN}\n     2\t${body}\n     3\t${tail}`, '\n     4\tThanks for reading this.'],
  [`${BEGIN}\r\n     2→${body}\r\n     3→${tail}`, '\r\n     4→Thanks for reading this.'],
  [`${BEGIN}\n 2 | ${body}\n 3 | ${tail}`, '\n 4 | Thanks for reading this.'],
  [`${BEGIN}\n2:${body}\n3:${tail}`, '\n4:Thanks for reading this.'],
  [`${BEGIN}\n2-${body}\n3-${tail}`, '\n4-Thanks for reading this.'],
  [`${BEGIN}\\n     2→${body}\\n     3→${tail}`, '\\n     4→Thanks for reading this.'],
  // A tab copied from a terminal arrives as spaces.
  [`${BEGIN}\n     2  ${body}\n     3  ${tail}`, '\n     4  Thanks for reading this.'],
  [`${BEGIN}\n2   ${body}\n3   ${tail}`, '\n4   Thanks for reading this.'],
  [`${BEGIN}\r\n1234567  ${body}\r\n1234568  ${tail}`, '\r\n1234569  Thanks for reading this.'],
  [`${BEGIN}\n     2  Proc-Type: 4,ENCRYPTED\n     3  \n     4  ${body}`, '\n     5  Thanks for reading this.'],
  [`${BEGIN}\nMIIEv...`, ''],
  [`${BEGIN}\n${body}\n${END}`, ' and the text after the block.'],
];

function streamed(chunks: readonly string[]): string {
  const stream = createStreamingRedactor({ vendorKeys: true });
  return chunks.map(chunk => stream.push(chunk)).join('') + stream.flush();
}

function expectEverySplit(input: string, expected: string): void {
  expect(redactVendorKeys({ text: input })).toBe(expected);
  for (let at = 0; at <= input.length; at += 1) {
    expect(streamed([input.slice(0, at), input.slice(at)])).toBe(expected);
  }
  expect(streamed([...input])).toBe(expected);
}

describe('private key headers', () => {
  it.each(mentions)('leaves a mention and the text after it alone: %j', (text) => {
    expectEverySplit(text, text);
    expect(redactSecrets({ input: text })).toBe(text);
  });

  it.each(forms)('masks key content and keeps what follows: %j', (key, after) => {
    expectEverySplit(`intro\n${key}${after}`, `intro\n[REDACTED:private_key]${after}`);
    expect(redactSecrets({ input: `${key}${after}` })).toBe(`[REDACTED:credential]${after}`);
  });

  it.each(forms)('masks a key cut off at any position of its first line: %j', (key) => {
    const start = key.indexOf('MII');
    for (let length = start + 3; length <= start + 40 && length <= key.length; length += 1) {
      const text = key.slice(0, length);
      if (text.slice(start).includes('\n') || text.endsWith('\\')) break;
      expect(redactVendorKeys({ text })).not.toContain('MII');
      expect(streamed([...text])).not.toContain('MII');
    }
  });

  it('releases a mentioned header as soon as key content is ruled out', () => {
    const stream = createStreamingRedactor({ vendorKeys: true });
    expect(stream.push(`${BEGIN} is th`)).toBe(`${BEGIN} is th`);
  });

  it('keeps a mention when a real block follows it', () => {
    const block = `${BEGIN}\n${body}\n${END}`;
    expectEverySplit(`Write ${BEGIN} first:\n${block}`, `Write ${BEGIN} first:\n[REDACTED:private_key]`);
  });

  it.each(['\n', '\r\n'])('masks a numbered private-key block with %j line endings', newline => {
    const input = [`     9\t${BEGIN}`, `    10\t${body}`, `    11\t${tail}`, `    12\t${END}`, '    13\tDone.'].join(newline);
    expectEverySplit(input, `     9\t[REDACTED:private_key]${newline}    13\tDone.`);
  });

  it('masks a numbered private-key block whose tabs became spaces', () => {
    const input = [`     9  ${BEGIN}`, `    10  ${body}`, `    11  ${tail}`, `    12  ${END}`, '    13  Done.'].join('\n');
    expectEverySplit(input, '     9  [REDACTED:private_key]\n    13  Done.');
  });

  it('masks a numbered block, whole or cut off, whose numbers are followed by one space', () => {
    const lines = [` 9 ${BEGIN}`, `10 ${body}`, `11 ${tail}`];
    expectEverySplit([...lines, `12 ${END}`, '13 Done.'].join('\n'), ' 9 [REDACTED:private_key]\n13 Done.');
    expectEverySplit([...lines, '12 Thanks for reading this.'].join('\n'), ' 9 [REDACTED:private_key]\n12 Thanks for reading this.');
  });

  it('masks a block whose lines a search numbered with colons and dashes', () => {
    const input = [`1:${BEGIN}`, `2-${body}`, `3-${tail}`, `4-${END}`, '5-Done here.'].join('\n');
    expectEverySplit(input, '1:[REDACTED:private_key]\n5-Done here.');
  });

  it.each(['\t', '→', ' | ', ':', '-', '  ', ' '])('masks a cut-off numbered key line by line, divided by %j', divider => {
    const lines = createPrivateKeyLineRedactor({});
    expect(lines.redact({ text: ` 1${divider}${BEGIN}` })).toBe(` 1${divider}[REDACTED:credential]`);
    expect(lines.redact({ text: ` 2${divider}${body}` })).toBe('');
    expect(lines.redact({ text: ` 3${divider}${tail}` })).toBe('');
    expect(lines.redact({ text: ` 4${divider}Thanks for reading this.` })).toBe(` 4${divider}Thanks for reading this.`);
  });

  it('never shows key characters while the key is arriving', () => {
    const stream = createStreamingRedactor({ vendorKeys: true });
    const shown = [...`${BEGIN}\n${body}\n${tail}\ndone and dusted`].map(character => stream.push(character)).join('');
    expect(shown + stream.flush()).toBe('[REDACTED:private_key]\ndone and dusted');
  });

  it.each([`Comment: ${BEGIN}`, `<${BEGIN}>`])('masks a whole later block quoted by %j after a BEGIN line', quote => {
    const text = [BEGIN, `7 ${quote}`, 'name: value', END].join('\n');
    expect(redactVendorKeys({ text })).toBe('[REDACTED:private_key]');
  });

  it('masks a cut-off key after a wrapped start with a caption', () => {
    const text = [BEGIN, `<example ${BEGIN} caption>`, body, tail, 'Done here.'].join('\n');
    expect(redactVendorKeys({ text })).toBe('[REDACTED:private_key]\nDone here.');
  });

  it('masks the cut-off key after a run of wrapped starts with captions', () => {
    const mention = `<example ${BEGIN} caption>`;
    const text = [BEGIN, mention, mention, mention, body, tail, 'Done here.'].join('\n');
    expect(redactVendorKeys({ text })).toBe(`${BEGIN}\n${mention}\n<example [REDACTED:private_key]\nDone here.`);
  });

  it('leaves repeated wrapped start lines readable without rescanning the rest at each line', () => {
    const line = `<${BEGIN}>\n`;
    const text = line.repeat(Math.ceil(200_000 / line.length));
    const started = performance.now();
    expect(redactVendorKeys({ text })).toBe(text);
    expect(performance.now() - started).toBeLessThan(2000);
  }, 60_000);

  it('does not let a mention swallow later lines', () => {
    const lines = createPrivateKeyLineRedactor({});
    expect(lines.redact({ text: mentions[0]! })).toBe(mentions[0]);
    expect(lines.redact({ text: BEGIN })).toBe('[REDACTED:credential]');
    expect(lines.redact({ text: 'this is not a key' })).toBe('this is not a key');
    expect(lines.redact({ text: 'next line' })).toBe('next line');
  });
});

// The separator pattern repeats inside a repeated group, so a header with no END line must not backtrack badly.
describe('private key rules on hostile text', () => {
  const fillers = [' ', '\r\n', '<', '<a>', '\\', '\\n', '.', 'the key ', '- ', '// ', '"> ', 'Version: ', 'a\n', `${BEGIN} `,
    '\n1\t', '\n1:', '\n 1', '\n12------', '1| ',
    // Numbered blank lines whose tabs became spaces.
    '\n1  ', '1  \n', '\n   12    ',
    // One space, alone and before each divider that could be taken a second way.
    '\n1 ', '1 \n', '\n12 ,', '\n1 |', '\n1 | ', '\n1 \t', '\n1 :', '\n1 - ', '\n1 -', '\n1 ------'];

  it.each(fillers)('stays linear on 200 KB of %j after a BEGIN line', filler => {
    const text = `${BEGIN}${filler.repeat(Math.ceil(200_000 / filler.length))}!`;
    const started = performance.now();
    redactVendorKeys({ text });
    createPrivateKeyLineRedactor({}).redact({ text });
    // Linear work takes milliseconds; quadratic work on this much text takes far longer.
    expect(performance.now() - started).toBeLessThan(2000);
  });
});
