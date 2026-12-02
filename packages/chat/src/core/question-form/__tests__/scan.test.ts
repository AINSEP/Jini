import { describe, expect, it } from 'vitest';
import {
  splitOnQuestionForms,
} from '../scan.js';

const completeForm = (required: { input: string }) => splitOnQuestionForms(required).find(segment => segment.kind === 'form')?.form ?? null;

const Q = { id: 'a', label: 'A' };
const body = (extra: Record<string, unknown> = {}) => JSON.stringify({ questions: [Q], ...extra });

describe('splitOnQuestionForms block boundaries', () => {
  it('keeps a complete form and leaves a later unterminated block as prose', () => {
    const input = `<question-form>${body()}</question-form>tail<question-form>{"questions":[`;
    const segments = splitOnQuestionForms({ input });
    expect(segments.map((s) => s.kind)).toEqual(['form', 'text']);
    expect(segments[1]).toEqual({ kind: 'text', text: 'tail<question-form>{"questions":[' });
  });

  it('matches a close tag whose case differs from the open tag', () => {
    const segments = splitOnQuestionForms({ input: `<Question-Form>${body()}</QUESTION-FORM>` });
    expect(segments).toHaveLength(1);
    expect(segments[0]?.kind).toBe('form');
  });

  it('emits two adjacent forms with no empty prose segment between them', () => {
    const block = `<question-form>${body()}</question-form>`;
    expect(splitOnQuestionForms({ input: block + block }).map((s) => s.kind)).toEqual(['form', 'form']);
  });

  it('returns no segments for empty input', () => {
    expect(splitOnQuestionForms({ input: '' })).toEqual([]);
  });

  it('keeps the exact raw block text on a parsed form segment', () => {
    const raw = `<ask-question title="T">${body()}</ask-question>`;
    expect(splitOnQuestionForms({ input: `x${raw}y` }).find(segment => segment.kind === 'form')?.raw).toBe(raw);
  });

  it('finds the first parseable form after a malformed one', () => {
    const input = `<question-form>nope</question-form><question-form>${body({ id: 'second' })}</question-form>`;
    expect(splitOnQuestionForms({ input }).find(segment => segment.kind === 'form')?.form.id).toBe('second');
  });
});

describe('complete form parsing (tryParseForm)', () => {
  it('rejects a JSON array body', () => {
    expect(completeForm({ input: '<question-form>[]</question-form>' })).toBeNull();
  });

  it('unwraps a bare ``` fence with no json tag', () => {
    expect(completeForm({ input: `<question-form>\n\`\`\`\n${body()}\n\`\`\`\n</question-form>` })?.questions).toHaveLength(1);
  });

  it('rejects a form whose every question entry is unusable', () => {
    expect(completeForm({ input: '<question-form>{"questions":[1,null,"x"]}</question-form>' })).toBeNull();
  });

  it('keeps an empty-string id attribute rather than falling back to the body id', () => {
    expect(completeForm({ input: `<question-form id="">${body({ id: 'body-id' })}</question-form>` })?.id).toBe('');
  });

  it('keeps a whitespace-only body title on the complete path', () => {
    expect(completeForm({ input: `<question-form>${body({ title: '  ' })}</question-form>` })?.title).toBe('  ');
  });

  it('drops an empty description and submitLabel', () => {
    const form = completeForm({ input: `<question-form>${body({ description: '', submitLabel: '' })}</question-form>` });
    expect(form).not.toHaveProperty('description');
    expect(form).not.toHaveProperty('submitLabel');
  });

  it('ignores non-string id and title in the body', () => {
    const form = completeForm({ input: `<question-form>${body({ id: 7, title: false })}</question-form>` });
    expect(form?.id).toBe('discovery');
    expect(form?.title).toBe('A few quick questions');
  });
});
