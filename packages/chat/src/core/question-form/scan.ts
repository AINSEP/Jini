/**
 * @module question-form/scan
 *
 * Markup segmentation for `<question-form>` / `<ask-question>` blocks:
 * locating open/close tags and splitting prose from complete form JSON.
 * Split out of the original single-file
 * `question-form.ts`; see `../question-form.ts` for the public facade, the
 * block format, and the tag-name-alias rule.
 */
import { parseQuotedAttrs } from '../util/markup-attributes.js';
import { asRecord, mapRawQuestion, nonEmptyString, omitUndefined, stringOrUndefined } from './normalize.js';
import type { FormQuestion, FormSegment, QuestionForm } from './types.js';

// `question-form` is the canonical tag; `ask-question` is an alias the model
// occasionally drifts to. The close tag must match the open tag name, so each
// match captures the name and computes its own close-tag string. Matching is
// case-insensitive so `<Question-Form>` / `<ASK-QUESTION>` still parse.
const OPEN_RE = /<(question-form|ask-question)\b([^>]*)>/i;

interface Block {
  start: number;
  bodyStart: number;
  /** Where the close tag starts, or `input.length` while it hasn't streamed in. */
  bodyEnd: number;
  /** Past the close tag, or `input.length` while it hasn't streamed in. */
  end: number;
  closed: boolean;
  rawAttrs: string;
}

/** The first question-form block opening at or after `from`, or `null` when there is none. */
function locateBlock({ input, from }: { input: string; from: number }): Block | null {
  const m = OPEN_RE.exec(input.slice(from));
  if (!m) return null;
  // Group 1 is a mandatory (non-optional) alternation and group 2 is an
  // unconditional `*`-quantified capture, so both always participate whenever
  // `m` itself is non-null — `noUncheckedIndexedAccess` just can't see that
  // from the regex alone.
  const closeTag = `</${m[1]!.toLowerCase()}>`;
  const start = from + m.index;
  const bodyStart = start + m[0].length;
  const closeIdx = findCloseTag(input, bodyStart, closeTag);
  const closed = closeIdx !== -1;
  return {
    start,
    bodyStart,
    bodyEnd: closed ? closeIdx : input.length,
    end: closed ? closeIdx + closeTag.length : input.length,
    closed,
    rawAttrs: m[2]!,
  };
}

/**
 * Split `input` into ordered prose/form segments. Scans repeatedly for
 * `question-form`/`ask-question` opens; for each, locates the matching close
 * tag and tries to parse the JSON body. A block that doesn't parse cleanly,
 * or has no close tag yet, is left in the prose stream verbatim.
 *
 * @complexity O(n) amortized in `input.length` — each iteration advances the
 *   cursor past the segment it just emitted.
 */
export function splitOnQuestionForms({ input }: { input: string }): FormSegment[] {
  const out: FormSegment[] = [];
  let cursor = 0;
  while (cursor < input.length) {
    const block = locateBlock({ input, from: cursor });
    if (!block?.closed) {
      // No block, or an unterminated one — leave the rest as prose so we don't swallow it.
      out.push({ kind: 'text', text: input.slice(cursor) });
      break;
    }
    if (block.start > cursor) {
      out.push({ kind: 'text', text: input.slice(cursor, block.start) });
    }
    const raw = input.slice(block.start, block.end);
    const form = tryParseForm(input.slice(block.bodyStart, block.bodyEnd), parseQuotedAttrs({ raw: block.rawAttrs }));
    // Malformed — keep raw text so the user can still see it.
    out.push(form ? { kind: 'form', form, raw } : { kind: 'text', text: raw });
    cursor = block.end;
  }
  return out;
}

function findCloseTag(input: string, from: number, closeTag: string): number {
  const closeLower = closeTag.toLowerCase();
  const tagLen = closeTag.length;
  const maxStart = input.length - tagLen;
  for (let i = from; i <= maxStart; i++) {
    if (input.slice(i, i + tagLen).toLowerCase() === closeLower) {
      return i;
    }
  }
  return -1;
}

function tryParseForm(body: string, attrs: Record<string, string>): QuestionForm | null {
  // Allow the JSON to be wrapped in a fenced ```json block — common when the
  // model echoes its own indented body.
  const stripped = body
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/```\s*$/i, '')
    .trim();
  let data: unknown;
  try {
    data = JSON.parse(stripped);
  } catch {
    return null;
  }
  const obj = asRecord({ raw: data });
  if (!obj || !Array.isArray(obj.questions)) return null;
  const questions = obj.questions.flatMap((q: unknown, index) => mapRawQuestion({ q, index }) ?? []);
  if (questions.length === 0) return null;
  return assembleForm({ attrs, top: obj, bodyId: stringOrUndefined({ raw: obj.id }), bodyTitle: stringOrUndefined({ raw: obj.title }), questions });
}

// Open-tag attrs win over the body's id/title, which win over the defaults.
function assembleForm({ attrs, top, bodyId, bodyTitle, questions }: {
  attrs: Record<string, string>;
  top: Record<string, unknown>;
  bodyId: string | undefined;
  bodyTitle: string | undefined;
  questions: FormQuestion[];
}): QuestionForm {
  return omitUndefined({
    id: attrs.id ?? bodyId ?? 'discovery',
    title: attrs.title ?? bodyTitle ?? 'A few quick questions',
    questions,
    description: nonEmptyString({ raw: top.description }),
    submitLabel: nonEmptyString({ raw: top.submitLabel }),
  });
}
