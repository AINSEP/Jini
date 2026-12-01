import { useEffect, useMemo, useState } from 'react';
import type { QuestionForm as QuestionFormType } from '../../core/index.js';
import { canonicalizeQuestionValue, emptyQuestionValue, questionValueIsKnown, splitCustomEntries } from './QuestionForm.values.js';

type Question = QuestionFormType['questions'][number];
type Answers = Record<string, string | string[]>;

/** Owns the editable answers plus the picked files; every edit is a no-op once the form is locked. */
export function useQuestionAnswers(
  { form, submittedAnswers, locked }: { form: QuestionFormType; submittedAnswers: Answers | undefined; locked: boolean },
) {
  const initial = useMemo(() => buildInitialState({ form, submitted: submittedAnswers }), [form, submittedAnswers]);
  const [answers, setAnswers] = useState<Answers>(initial);
  const [fileAnswers, setFileAnswers] = useState<Record<string, File[]>>({});
  useEffect(() => {
    setFileAnswers({});
  }, [form.id]);
  useEffect(() => {
    setAnswers((prev) => backfillAnswers(prev, form, submittedAnswers));
  }, [form, submittedAnswers]);
  function update(id: string, value: string | string[]) {
    if (locked) return;
    const next = { ...answers, [id]: value };
    setAnswers(next);
  }
  function toggleCheckbox(id: string, option: string, maxSelections?: number) {
    if (locked) return;
    const current = Array.isArray(answers[id]) ? (answers[id] as string[]) : [];
    const has = current.includes(option);
    if (!has && maxSelections !== undefined && current.length >= maxSelections) return;
    const next = has ? current.filter((v) => v !== option) : [...current, option];
    const nextAnswers = { ...answers, [id]: next };
    setAnswers(nextAnswers);
  }
  function updateCheckboxCustom(q: Question, raw: string) {
    if (locked) return;
    const current = Array.isArray(answers[q.id]) ? (answers[q.id] as string[]) : [];
    const fixed = current.filter((entry) => questionValueIsKnown({ q, value: entry }));
    update(q.id, [...fixed, ...splitCustomEntries(raw)]);
  }
  function selectFiles(q: Question, list: FileList | null) {
    const files = Array.from(list ?? []), names = files.map((file) => file.name);
    setFileAnswers((current) => ({ ...current, [q.id]: files }));
    update(q.id, q.multiple ? names : (names[0] ?? ''));
  }
  return { answers, setAnswers, fileAnswers, handlers: { update, toggleCheckbox, updateCheckboxCustom, selectFiles } };
}

function buildInitialState({ form, submitted }: { form: QuestionFormType; submitted: Answers | undefined }): Answers {
  const out: Answers = {};
  for (const q of form.questions) out[q.id] = initialQuestionValue({ q, submitted });
  return out;
}

/** Submitted answers beat defaults, then the empty value. */
function initialQuestionValue({ q, submitted }: { q: Question; submitted: Answers | undefined }): string | string[] {
  if (submitted?.[q.id] !== undefined) return canonicalizeQuestionValue({ q, value: submitted[q.id]! });
  if (q.defaultValue !== undefined) return canonicalizeQuestionValue({ q, value: q.defaultValue });
  return emptyQuestionValue(q);
}

/** Questions that stream in after mount get their initial value; answers already set are kept. */
function backfillAnswers(prev: Answers, form: QuestionFormType, submitted: Answers | undefined): Answers {
  let changed = false;
  const next = { ...prev };
  for (const q of form.questions) {
    if (next[q.id] !== undefined) continue;
    changed = true;
    next[q.id] = initialQuestionValue({ q, submitted });
  }
  return changed ? next : prev;
}

