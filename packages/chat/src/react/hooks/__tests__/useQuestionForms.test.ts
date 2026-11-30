import { renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { ChatMessage, QuestionForm } from '../../../core/index.js';
import { parseSubmittedAnswers, useQuestionForms } from '../useQuestionForms.js';

const FORM_CONTENT = `Let's clarify a few things.
<question-form id="discovery" title="Quick brief">
{
  "questions": [
    { "id": "platform", "label": "Platform", "type": "radio", "options": ["Mobile", "Desktop"], "required": true }
  ]
}
</question-form>`;

describe('useQuestionForms', () => {
  it('finds no forms in a plain conversation', () => {
    const messages: ChatMessage[] = [{ id: '1', role: 'user', content: 'hello' }];
    const { result } = renderHook(() => useQuestionForms({ messages: messages }));
    expect(result.current.forms).toEqual([]);
    expect(result.current.activeForm).toBeNull();
  });

  it('marks the form on the most recent assistant message as active/interactive', () => {
    const messages: ChatMessage[] = [
      { id: '1', role: 'user', content: 'help me build something' },
      { id: '2', role: 'assistant', content: FORM_CONTENT },
    ];
    const { result } = renderHook(() => useQuestionForms({ messages: messages }));
    expect(result.current.forms).toHaveLength(1);
    expect(result.current.activeForm?.form.id).toBe('discovery');
    expect(result.current.activeForm?.interactive).toBe(true);
    expect(result.current.activeForm?.submittedAnswers).toBeUndefined();
  });

  it('recovers submitted answers from the following user message and marks the form non-interactive', () => {
    const messages: ChatMessage[] = [
      { id: '1', role: 'user', content: 'help me build something' },
      { id: '2', role: 'assistant', content: FORM_CONTENT },
      { id: '3', role: 'user', content: '[form answers — discovery]\n- Platform: Mobile' },
    ];
    const { result } = renderHook(() => useQuestionForms({ messages: messages }));
    const form = result.current.forms[0]!;
    expect(form.interactive).toBe(false);
    expect(form.submittedAnswers).toEqual({ platform: 'Mobile' });
    expect(result.current.activeForm).toBeNull();
  });

  it('buildSubmission formats answers into the transcript-safe text the host sends back', () => {
    const messages: ChatMessage[] = [{ id: '2', role: 'assistant', content: FORM_CONTENT }];
    const { result } = renderHook(() => useQuestionForms({ messages: messages }));
    const form = result.current.forms[0]!.form;
    const text = result.current.buildSubmission(form, { platform: 'Mobile' });
    expect(text).toContain('[form answers — discovery]');
    expect(text).toContain('Platform: Mobile');
  });

  it('an older form is not interactive once a newer assistant message exists', () => {
    const messages: ChatMessage[] = [
      { id: '1', role: 'assistant', content: FORM_CONTENT },
      { id: '2', role: 'assistant', content: 'moving on without answering' },
    ];
    const { result } = renderHook(() => useQuestionForms({ messages: messages }));
    expect(result.current.forms[0]?.interactive).toBe(false);
    expect(result.current.activeForm).toBeNull();
  });

  it('returns empty results for an undefined messages array', () => {
    const { result } = renderHook(() => useQuestionForms({ messages: undefined }));
    expect(result.current.forms).toEqual([]);
    expect(result.current.activeForm).toBeNull();
  });

  it('returns empty results for an empty messages array', () => {
    const { result } = renderHook(() => useQuestionForms({ messages: [] }));
    expect(result.current.forms).toEqual([]);
    expect(result.current.activeForm).toBeNull();
  });

  it('treats a following user message that is not a recognizable form-answers reply as unsubmitted (the ?? undefined fallback)', () => {
    const messages: ChatMessage[] = [
      { id: '1', role: 'user', content: 'help me build something' },
      { id: '2', role: 'assistant', content: FORM_CONTENT },
      { id: '3', role: 'user', content: 'just a normal follow-up message, not a form reply' },
    ];
    const { result } = renderHook(() => useQuestionForms({ messages: messages }));
    const form = result.current.forms[0]!;
    expect(form.submittedAnswers).toBeUndefined();
    // Not the last message anymore, so it's also not interactive.
    expect(form.interactive).toBe(false);
  });

  it('lists every form oldest first with only the last one active, carrying raw and messageId', () => {
    const messages: ChatMessage[] = [
      { id: 'a1', role: 'assistant', content: FORM_CONTENT },
      { id: 'u1', role: 'user', content: 'skip that' },
      { id: 'a2', role: 'assistant', content: 'no form in this one' },
      { id: 'a3', role: 'assistant', content: FORM_CONTENT },
    ];
    const { result } = renderHook(() => useQuestionForms({ messages: messages }));
    expect(result.current.forms.map((f) => [f.messageId, f.interactive])).toEqual([
      ['a1', false],
      ['a3', true],
    ]);
    expect(result.current.forms[1]?.raw).toContain('<question-form id="discovery"');
    expect(result.current.activeForm).toBe(result.current.forms[1]);
  });

  it('does not read answers from a following assistant message even if it looks like a form reply', () => {
    const messages: ChatMessage[] = [
      { id: '2', role: 'assistant', content: FORM_CONTENT },
      { id: '3', role: 'assistant', content: '[form answers — discovery]\n- Platform: Mobile' },
    ];
    const { result } = renderHook(() => useQuestionForms({ messages: messages }));
    expect(result.current.forms[0]?.submittedAnswers).toBeUndefined();
  });

  it('ignores a form-shaped block inside a user message', () => {
    const messages: ChatMessage[] = [{ id: '1', role: 'user', content: FORM_CONTENT }];
    const { result } = renderHook(() => useQuestionForms({ messages: messages }));
    expect(result.current.forms).toEqual([]);
  });
});

describe('parseSubmittedAnswers', () => {
  const radioForm: QuestionForm = {
    id: 'discovery',
    title: 'Quick brief',
    questions: [{ id: 'platform', label: 'Platform', type: 'radio', options: [{ label: 'Mobile (iOS/Android)', value: 'mobile' }] }],
  };

  const checkboxForm: QuestionForm = {
    id: 'discovery',
    title: 'Quick brief',
    questions: [{ id: 'colors', label: 'Colors', type: 'checkbox', options: [{ label: 'Red', value: 'red' }, { label: 'Blue', value: 'blue' }] }],
  };

  it('returns null when the message has no "[form answers" header at all', () => {
    expect(parseSubmittedAnswers({ form: radioForm, userMessageContent: "Sure, let's keep going." })).toBeNull();
  });

  it('returns null when the header matches but no body line is recognized', () => {
    const content = '[form answers — discovery]\nNo structured info here, just prose.';
    expect(parseSubmittedAnswers({ form: radioForm, userMessageContent: content })).toBeNull();
  });

  it('skips unrecognized-label lines and non-matching lines while keeping recognized ones', () => {
    const content = ['[form answers — discovery]', '- Platform: Mobile (iOS/Android)', '- Unknown Field: whatever', 'a plain sentence with no colon-prefix'].join('\n');
    const answers = parseSubmittedAnswers({ form: radioForm, userMessageContent: content });
    expect(answers).toEqual({ platform: 'mobile' });
  });

  it('decodes a "[value: ...]" suffix back to the option value for a single-answer question', () => {
    const content = '[form answers — discovery]\n- Platform: Mobile (iOS/Android) [value: mobile]';
    expect(parseSubmittedAnswers({ form: radioForm, userMessageContent: content })).toEqual({ platform: 'mobile' });
  });

  it('treats "(skipped)" as an empty answer for a single-answer question', () => {
    const content = '[form answers — discovery]\n- Platform: (Skipped)';
    expect(parseSubmittedAnswers({ form: radioForm, userMessageContent: content })).toEqual({ platform: '' });
  });

  it('decodes a comma-separated checkbox answer, stripping "[value: ...]" suffixes and filtering "(skipped)"/empty tokens', () => {
    const content = '[form answers — discovery]\n- Colors: Red, Blue [value: blue], (skipped),, ';
    const answers = parseSubmittedAnswers({ form: checkboxForm, userMessageContent: content });
    expect(answers).toEqual({ colors: ['red', 'blue'] });
  });
});

it('keeps a literal bracketed label or empty value suffix instead of inventing a choice', () => {
  const form: QuestionForm = { id: 'audit', title: 'Audit', questions: [
    { id: 'scope', label: 'Scope', type: 'radio', options: [{ value: 'manual', label: 'Manual [review]' }], required: false },
    { id: 'note', label: 'Note', type: 'text', required: false },
  ] };
  expect(parseSubmittedAnswers({ form, userMessageContent: '[form answers — audit]\n- Scope: Manual [review]\n- Note: Keep this [value:]' })).toEqual({
    scope: 'manual', note: 'Keep this [value:]',
  });
});

it.each(['\u2028', '\u2029'])('ignores a malformed answer containing an embedded line separator %j while keeping valid answers', separator => {
  const form: QuestionForm = { id: 'brief', title: 'Brief', questions: [
    { id: 'platform', label: 'Platform', type: 'text' },
    { id: 'summary', label: 'Summary', type: 'text' },
  ] };
  expect(parseSubmittedAnswers({ form, userMessageContent:
    `[form answers — brief]\n- Platform: Mobile${separator}Injected\n- Summary: Keep this answer`,
  })).toEqual({ summary: 'Keep this answer' });
});
