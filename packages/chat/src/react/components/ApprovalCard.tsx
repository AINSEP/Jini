import { useRef, useState, type ReactNode } from 'react';
import { createApprovalChoiceForm, type AgUiApprovalCardAnswerer, type ApprovalCardAnswer,
  type ApprovalCardRequest } from '../../core/ag-ui/approval-cards.js';
import { useT } from '../hooks/context.js';
import { QuestionForm } from './QuestionForm.js';

type Batch = Extract<ApprovalCardRequest, { kind: 'batch' }>;
type Choice = Extract<ApprovalCardRequest, { kind: 'choice' }>;
type Decision = Extract<ApprovalCardAnswer, { kind: 'batch' }>['decisions'][number]['decision'];
type T = ReturnType<typeof useT>;
type Submission = { stage: 'ready' | 'sending' | 'unsent' } | { stage: 'sent'; answer: ApprovalCardAnswer };

export interface ApprovalCardProps {
  card: ApprovalCardRequest;
  /** Pass the live turn's answer port only while the user has the answer right. */
  onAnswer?: (required: Parameters<AgUiApprovalCardAnswerer['answerCard']>[0]) => Promise<boolean>;
  useTHook?: typeof useT;
}

function targets(card: ApprovalCardRequest): string {
  return card.kind === 'batch' ? card.items.map(item => item.target).join(', ') : card.target;
}

function useSubmission({ card, onAnswer }: ApprovalCardProps): { state: Submission; send: (answer: ApprovalCardAnswer) => Promise<void> } {
  const [state, setState] = useState<Submission>({ stage: 'ready' });
  const attempted = useRef(false);
  const send = async (answer: ApprovalCardAnswer): Promise<void> => {
    if (!onAnswer || attempted.current) return;
    // The session is one-use. Lock before I/O as a same-tick click can beat a React render.
    attempted.current = true;
    setState({ stage: 'sending' });
    try {
      const accepted = await onAnswer({ cardId: card.id, answer });
      setState(accepted ? { stage: 'sent', answer } : { stage: 'unsent' });
    } catch {
      setState({ stage: 'unsent' });
    }
  };
  return { state, send };
}

function receipt({ card, answer, t }: { card: ApprovalCardRequest; answer: ApprovalCardAnswer; t: T }): string {
  if (card.kind !== 'batch' || answer.kind !== 'batch') return t('✓ Answered: {target}', { target: targets(card) });
  const allowed = new Set(answer.decisions.filter(item => item.decision === 'allow').map(item => item.id));
  const approved = card.items.filter(item => allowed.has(item.id)).map(item => item.target).join(', ');
  const denied = card.items.filter(item => !allowed.has(item.id)).map(item => item.target).join(', ');
  return [approved ? t('✓ Approved: {target}', { target: approved }) : '',
    denied ? t('Denied: {target}', { target: denied }) : ''].filter(Boolean).join(' · ');
}

/** Renders a live human answer right, not a tool result or a new chat prompt. */
export function ApprovalCard({ useTHook = useT, ...props }: ApprovalCardProps): ReactNode {
  const t = useTHook();
  return <ApprovalCardBody key={props.card.id} {...props} t={t} />;
}

function ApprovalCardBody(
  { t, useSubmissionHook = useSubmission, ...props }: ApprovalCardProps & { t: T; useSubmissionHook?: typeof useSubmission },
): ReactNode {
  const { card } = props;
  const { state, send } = useSubmissionHook(props);
  const label = card.kind === 'batch' ? t('Review actions') : card.target;
  const interactive = props.onAnswer !== undefined && state.stage === 'ready';
  return <section className="jini-approval-card" role="group" aria-label={label} data-card-id={card.id}>
    {state.stage === 'sent' ? <div className="jini-approval-receipt" role="status">{receipt({ card, answer: state.answer, t })}</div>
      : <ApprovalFields card={card} interactive={interactive} send={send} t={t} />}
    {state.stage === 'unsent' ? <div role="status">{t('Could not send your decision for {target}.', { target: targets(card) })}</div> : null}
  </section>;
}

type Fields = { card: ApprovalCardRequest; interactive: boolean; send: (answer: ApprovalCardAnswer) => Promise<void>; t: T };

function ApprovalFields({ card, ...props }: Fields): ReactNode {
  return card.kind === 'batch' ? <BatchFields {...props} card={card} /> : <ChoiceFields {...props} card={card} />;
}

function BatchFields({ card, interactive, send, t }: Omit<Fields, 'card'> & { card: Batch }): ReactNode {
  const [draft, setDraft] = useState<ReadonlyMap<string, Decision>>(() => new Map());
  const select = (id: string, decision: Decision): void => setDraft(current => new Map(current).set(id, decision));
  const submit = (all: boolean): void => {
    if (!interactive || (!all && card.items.some(item => !draft.has(item.id)))) return;
    const decisions = card.items.map(item => ({ id: item.id, decision: all ? 'allow' as const : draft.get(item.id)! }));
    void send({ kind: 'batch', decisions });
  };
  return <>
    <div className="jini-approval-title">{t('Review actions')}</div>
    <ul className="jini-approval-items">
      {card.items.map(item => <BatchItem key={item.id} item={item} decision={draft.get(item.id)}
        interactive={interactive} select={select} t={t} />)}
    </ul>
    <div className="jini-approval-actions">
      <button type="button" disabled={!interactive} onClick={() => submit(true)}>{t('Approve all')}</button>
      <button type="button" disabled={!interactive || draft.size !== card.items.length} onClick={() => submit(false)}>{t('Submit decisions')}</button>
    </div>
  </>;
}

function BatchItem({ item, decision, interactive, select, t }: {
  item: Batch['items'][number]; decision: Decision | undefined; interactive: boolean;
  select: (id: string, decision: Decision) => void; t: T;
}): ReactNode {
  return <li className="jini-approval-item">
    <span>{item.target}</span>
    <button type="button" aria-label={t('Approve: {target}', { target: item.target })} aria-pressed={decision === 'allow'}
      disabled={!interactive} onClick={() => select(item.id, 'allow')}>{t('Approve')}</button>
    <button type="button" aria-label={t('Deny: {target}', { target: item.target })} aria-pressed={decision === 'deny'}
      disabled={!interactive} onClick={() => select(item.id, 'deny')}>{t('Deny')}</button>
  </li>;
}

function ChoiceFields({ card, interactive, send, t }: Omit<Fields, 'card'> & { card: Choice }): ReactNode {
  const form = createApprovalChoiceForm({ card });
  if (!form) return <div role="status">{t('The choices for {target} are unavailable.', { target: card.target })}</div>;
  return <QuestionForm form={form} interactive={interactive} onSubmit={(_text, answers) => {
    const value = answers[form.questions[0]!.id];
    if (typeof value === 'string') void send({ kind: 'choice', value });
  }} />;
}
