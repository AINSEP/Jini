import { createConsoleLogger, type Logger } from '@jini-ai/core/primitives/logger';
import { useCallback, useMemo, useRef } from 'react';
import type { MessageListProps } from '../../../components/MessageList.js';
import { parseSubmittedAnswers, useQuestionForms, type ParsedQuestionForm } from '../../../hooks/useQuestionForms.js';
import type { UseChatPaneResult } from './useChatPane.hooks.js';

/** Answers sent while a reply was still running wait in the queue, not yet in the transcript. */
function queuedAnswers({ form, queued }: { form: ParsedQuestionForm; queued: UseChatPaneResult['queuedMessages'] }) {
  const header = `[form answers — ${form.form.id}]`;
  const input = queued.find(({ text }) => text.startsWith(header));
  return input ? parseSubmittedAnswers({ form: form.form, userMessageContent: input.text }) : null;
}

/**
 * The `MessageList` props that make a `<question-form>` in the transcript answerable. A submitted
 * answer goes out as its own turn, so the composer draft and staged files stay where they are.
 */
export function useChatPaneQuestionForms(
  { pane, disabled }: { pane: UseChatPaneResult; disabled: boolean },
  { report }: { report?: Pick<Logger, 'error'> | undefined } = {},
): Pick<MessageListProps, 'activeQuestionFormMessageId' | 'questionFormSubmittedAnswersByMessageId' | 'onQuestionFormSubmit'> {
  const { forms, activeForm } = useQuestionForms({ messages: pane.conversation.messages });
  const { queuedMessages } = pane;
  const questionFormSubmittedAnswersByMessageId = useMemo(() => {
    const waiting = activeForm && queuedAnswers({ form: activeForm, queued: queuedMessages });
    return Object.fromEntries([
      ...forms.flatMap(({ messageId, submittedAnswers }) => submittedAnswers ? [[messageId, submittedAnswers] as const] : []),
      ...(activeForm && waiting ? [[activeForm.messageId, waiting] as const] : []),
    ]);
  }, [forms, activeForm, queuedMessages]);
  // Stable so a composer keystroke does not re-render the memoized transcript.
  const latest = useRef({ send: pane.sendAsNewMessage, report });
  latest.current = { send: pane.sendAsNewMessage, report };
  const onQuestionFormSubmit = useCallback((_messageId: string, text: string) => {
    // A refused send leaves the form open to submit again.
    const { send, report: logger = createConsoleLogger({ prefix: '' }) } = latest.current;
    void send(text).catch((error: unknown) => {
      logger.error({ message: '[@jini-ai/chat] ChatPane question form answer was not sent:' }, { error });
    });
  }, []);
  return {
    activeQuestionFormMessageId: activeForm?.messageId ?? null,
    questionFormSubmittedAnswersByMessageId,
    ...(disabled ? {} : { onQuestionFormSubmit }),
  };
}
