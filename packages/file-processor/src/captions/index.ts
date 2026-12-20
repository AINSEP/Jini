export type CaptionFormat = 'srt' | 'vtt';
export type CaptionCue = { startMs: number; endMs: number; text: string };

export type ParseCaptionsOptions = {
  allowWebVttHeaderArrow?: boolean;
  /** Treat unfinished tag-like text as literal when it has no closing bracket. */
  lenientCueMarkup?: boolean;
};

const MAX_BYTES = 48 * 1024;
const MAX_CUES = 500;
const MAX_CUE_TEXT = 1000;
const HOUR_MS = 3_600_000;
const MAX_TIME_MS = 999 * HOUR_MS;
const encoder = new TextEncoder();
const entities = {
  '&amp;': '&', '&lt;': '<', '&gt;': '>', '&nbsp;': '\u00a0', '&lrm;': '\u200e', '&rlm;': '\u200f',
};

function invalidCaption(): TypeError {
  return new TypeError('Invalid plain SRT or WebVTT captions.');
}

function checkFormat(format: CaptionFormat): void {
  if (format !== 'srt' && format !== 'vtt') throw invalidCaption();
}

function sizeError(): RangeError {
  return new RangeError('Caption text exceeds 48 KiB in UTF-8.');
}

function checkSize(text: string): void {
  if (text.length > MAX_BYTES || encoder.encode(text).length > MAX_BYTES) throw sizeError();
}

function checkCueCount(count: number): void {
  if (count > MAX_CUES) throw new RangeError('Captions exceed the 500 cue limit.');
}

function readTime(value: string, format: CaptionFormat): number {
  const pattern = format === 'srt' ? /^(\d{2,3}):([0-5]\d):([0-5]\d),(\d{3})$/ :
    /^(?:(\d{2,3}):)?([0-5]\d):([0-5]\d)\.(\d{3})$/;
  const match = pattern.exec(value);
  if (!match) throw invalidCaption();
  return Number(match[1] ?? 0) * HOUR_MS + Number(match[2]) * 60_000 + Number(match[3]) * 1000 + Number(match[4]);
}

function readTiming(line: string, format: CaptionFormat): Pick<CaptionCue, 'startMs' | 'endMs'> {
  const [start, end, extra] = line.trim().split(/[ \t]+-->[ \t]+/);
  if (start === undefined || end === undefined || extra !== undefined) throw invalidCaption();
  return { startMs: readTime(start, format), endMs: readTime(end, format) };
}

function validTime(ms: number): boolean {
  return Number.isInteger(ms) && ms >= 0 && ms <= MAX_TIME_MS;
}

function trimCueText(text: string): string {
  const trimmed = text.trim();
  if (trimmed.length > MAX_CUE_TEXT) throw new RangeError('Caption cue exceeds 1000 code units.');
  if (!trimmed || /\n[ \t]*\n/.test(trimmed)) throw invalidCaption();
  if (text.includes('\0') || text.includes('\r') || text.includes('{\\')) throw invalidCaption();
  return trimmed;
}

function validateCue({ startMs, endMs, text }: CaptionCue): CaptionCue {
  if (!validTime(startMs) || !validTime(endMs) || endMs <= startMs) throw invalidCaption();
  return { startMs, endMs, text: trimCueText(text) };
}

function withoutCueIdentifier(lines: string[], format: CaptionFormat): string[] {
  const first = lines[0] ?? '';
  if (first.includes('-->')) return lines;
  if (format === 'srt' && !/^\d+$/.test(first)) throw invalidCaption();
  if (format === 'vtt' && /^(STYLE|REGION)(?:\s|$)/.test(first)) throw invalidCaption();
  return lines.slice(1);
}

export class CaptionMarkupError extends TypeError {
  readonly code = 'INVALID_CUE_MARKUP';

  constructor() {
    super('Malformed cue markup in plain SRT or WebVTT captions.');
  }
}

function readCue(block: string, format: CaptionFormat, options: ParseCaptionsOptions): CaptionCue {
  const [timing = '', ...body] = withoutCueIdentifier(block.split('\n'), format);
  const rawText = body.join('\n');
  // The old parser tried to detect empty tags and tag starts without a closing bracket before decoding escaped text.
  // Those forms can be literal cue text; a second opening bracket inside a tag-like token is malformed.
  // In lenient mode the nested opening needs a closing bracket before it counts as markup.
  // A closed nested tag is malformed even with spaces or attributes.
  const malformed = options.lenientCueMarkup
    ? /<(?:[A-Za-z/!?]|[0-9]+:)[^<>\n]*<+[^<>\n]*>/
    : /<(?:[A-Za-z/!?]|[0-9]+:)[^\s<>]*</;
  if (malformed.test(rawText)) throw new CaptionMarkupError();
  if (/<[^<>]+>/.test(rawText)) throw invalidCaption();
  const text = rawText.replace(/&(amp|lt|gt|nbsp|lrm|rlm);/g, match => entities[match as keyof typeof entities]);
  return validateCue({ ...readTiming(timing, format), text });
}

function rejectNul(text: string): void {
  if (text.includes('\0')) throw invalidCaption();
}

function webVttCueBlocks(blocks: string[], options: ParseCaptionsOptions): string[] {
  const header = blocks.shift() ?? '';
  // Some producers use the timing delimiter in title text. The option applies only to the header.
  if (!/^WEBVTT(?:[ \t][^\n]*)?$/.test(header) || (!options.allowWebVttHeaderArrow && header.includes('-->'))) throw invalidCaption();
  const cues = blocks.filter(block => !/^NOTE(?:[ \t]|\n|$)/.test(block));
  // Lenient WebVTT only validates content that survives NOTE removal, including cue identifiers.
  if (options.lenientCueMarkup) {
    rejectNul(header);
    cues.forEach(rejectNul);
  }
  return cues;
}

function captionBlocks(text: string, format: CaptionFormat, options: ParseCaptionsOptions): string[] {
  // Keep validating the entire input up front in strict mode and for SRT, which has no NOTE blocks.
  if (format !== 'vtt' || !options.lenientCueMarkup) rejectNul(text);
  const source = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').trim();
  const blocks = source ? source.split(/\n(?:[ \t]*\n)+/) : [];
  return format === 'srt' ? blocks : webVttCueBlocks(blocks, options);
}

function byTime(a: CaptionCue, b: CaptionCue): number {
  return a.startMs - b.startMs || a.endMs - b.endMs;
}

/** Parse bounded, plain-text cues in timestamp order. Limits throw RangeError and invalid syntax throws TypeError. */
export function parseCaptions(
  { format, text }: { format: CaptionFormat; text: string },
  options: ParseCaptionsOptions = {},
): CaptionCue[] {
  checkFormat(format);
  checkSize(text);
  const blocks = captionBlocks(text, format, options);
  checkCueCount(blocks.length);
  return blocks.map(block => readCue(block, format, options)).sort(byTime);
}

function writeTime(ms: number, format: CaptionFormat): string {
  const parts = [Math.floor(ms / HOUR_MS), Math.floor(ms / 60_000) % 60, Math.floor(ms / 1000) % 60];
  const whole = parts.map(part => String(part).padStart(2, '0')).join(':');
  return whole + (format === 'srt' ? ',' : '.') + String(ms % 1000).padStart(3, '0');
}

function writeCue(cue: CaptionCue, format: CaptionFormat, index: number): string {
  const indexLine = format === 'srt' ? `${index + 1}\n` : '';
  const timing = `${writeTime(cue.startMs, format)} --> ${writeTime(cue.endMs, format)}`;
  const text = cue.text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
  return indexLine + timing + '\n' + text + '\n';
}

/** Write canonical LF-delimited captions, escaping text for plain playback. */
export function writeCaptions({ format, cues }: { format: CaptionFormat; cues: readonly CaptionCue[] }): string {
  checkFormat(format);
  checkCueCount(cues.length);
  const ordered = cues.map(validateCue).sort(byTime);
  let rendered = format === 'vtt' ? 'WEBVTT\n\n' : '';
  let byteCount = rendered.length;
  for (const [index, cue] of ordered.entries()) {
    const block = (index === 0 ? '' : '\n') + writeCue(cue, format, index);
    byteCount += encoder.encode(block).length;
    if (byteCount > MAX_BYTES) throw sizeError();
    rendered += block;
  }
  return rendered;
}
