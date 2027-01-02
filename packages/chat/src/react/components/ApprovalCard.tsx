import { useRef, useState, type ReactNode } from 'react';
import { createApprovalChoiceForm, readApprovalChoiceSchema, type AgUiApprovalCardAnswerer, type ApprovalCardAnswer,
  type ApprovalCardReopenResult, type ApprovalCardRequest } from '../../core/ag-ui/approval-cards.js';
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
  expired?: boolean;
  /** The host rechecks the parked call and publishes its fresh card on success. */
  onRunAgain?: (required: { cardId: string }) => Promise<ApprovalCardReopenResult>;
  useTHook?: typeof useT;
}

/** Whether the host still takes an answer for this card. */
export function canAnswerCard({ onAnswer, expired }: Pick<ApprovalCardProps, 'onAnswer' | 'expired'>): boolean {
  return Boolean(onAnswer && !expired);
}

function itemTitle({ title, target }: { title?: string | undefined; target: string }): string {
  return title ?? target;
}

function targets(card: ApprovalCardRequest): string {
  return card.kind === 'batch' ? card.items.map(itemTitle).join(', ') : itemTitle(card);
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

/** The offered choice when it is exactly `allow` or `deny`; other choices and typed answers are neither. */
function offeredDecision({ card, answer }: { card: ApprovalCardRequest; answer: ApprovalCardAnswer }): Decision | undefined {
  if (card.kind !== 'choice' || answer.kind !== 'choice') return undefined;
  if (answer.value !== 'allow' && answer.value !== 'deny') return undefined;
  const offered = readApprovalChoiceSchema({ requestedSchema: card.requestedSchema })?.options;
  return offered?.some(option => option.value === answer.value) ? answer.value : undefined;
}

const DECIDED_RECEIPT = { allow: '✓ Approved: {target}', deny: 'Denied: {target}' } as const;

function receipt({ card, answer, t }: { card: ApprovalCardRequest; answer: ApprovalCardAnswer; t: T }): string {
  if (card.kind !== 'batch' || answer.kind !== 'batch') {
    const decision = offeredDecision({ card, answer });
    return t(decision ? DECIDED_RECEIPT[decision] : '✓ Answered: {target}', { target: targets(card) });
  }
  const allowed = new Set(answer.decisions.filter(item => item.decision === 'allow').map(item => item.id));
  const approved = card.items.filter(item => allowed.has(item.id)).map(itemTitle).join(', ');
  const denied = card.items.filter(item => !allowed.has(item.id)).map(itemTitle).join(', ');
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
  const label = card.kind === 'batch' ? t('Review actions') : itemTitle(card);
  const interactive = props.onAnswer !== undefined && state.stage === 'ready' && !props.expired;
  return <section className="jini-approval-card" role="group" aria-label={label} data-card-id={card.id}>
    {state.stage === 'sent' ? <div className="jini-approval-receipt" role="status">{receipt({ card, answer: state.answer, t })}</div>
      : <ApprovalFields card={card} interactive={interactive} send={send} t={t} />}
    {state.stage === 'unsent' ? <div role="status">{t('Could not send your decision for {target}.', { target: targets(card) })}</div> : null}
    {props.expired && <ExpiredApproval cardId={card.id} onRunAgain={props.onRunAgain} t={t} />}
  </section>;
}

function ExpiredApproval({ cardId, onRunAgain, t }: {
  cardId: string; onRunAgain: ApprovalCardProps['onRunAgain']; t: T;
}): ReactNode {
  const attempted = useRef(false);
  const [disabled, setDisabled] = useState(false);
  const [message, setMessage] = useState('');
  async function reopen(): Promise<void> {
    if (!onRunAgain || attempted.current) return;
    attempted.current = true;
    setDisabled(true);
    setMessage('');
    try {
      const result = await onRunAgain({ cardId });
      if (result.status === 'changed') setMessage(result.message);
      if (result.status === 'unavailable') setMessage(t('This request is no longer available.'));
    } catch {
      attempted.current = false;
      setDisabled(false);
      setMessage(t('Could not reopen this request.'));
    }
  }
  return <div className="jini-approval-expired">
    <p role="status">{t('This request expired before you answered it. Nothing ran.')}</p>
    {message && <p role="status">{message}</p>}
    {onRunAgain && <button type="button" disabled={disabled} onClick={() => void reopen()}>{t('Run again')}</button>}
  </div>;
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
      <button type="button" className={card.items.some(item => item.danger) ? 'jini-approval-danger' : undefined}
        disabled={!interactive} onClick={() => submit(true)}>{t('Approve all')}</button>
      <button type="button" disabled={!interactive || draft.size !== card.items.length} onClick={() => submit(false)}>{t('Submit decisions')}</button>
    </div>
  </>;
}

function BatchItem({ item, decision, interactive, select, t }: {
  item: Batch['items'][number]; decision: Decision | undefined; interactive: boolean;
  select: (id: string, decision: Decision) => void; t: T;
}): ReactNode {
  const title = itemTitle(item);
  return <li className="jini-approval-item">
    <div><span>{title}</span><ApprovalDetails item={item} t={t} /></div>
    <button type="button" className={item.danger ? 'jini-approval-danger' : undefined} aria-label={t('Approve: {target}', { target: title })} aria-pressed={decision === 'allow'}
      disabled={!interactive} onClick={() => select(item.id, 'allow')}>{t('Approve')}</button>
    <button type="button" aria-label={t('Deny: {target}', { target: title })} aria-pressed={decision === 'deny'}
      disabled={!interactive} onClick={() => select(item.id, 'deny')}>{t('Deny')}</button>
  </li>;
}

function ApprovalDetails({ item, t }: { item: Batch['items'][number] | Choice; t: T }): ReactNode {
  return <>
    {item.summary && item.summary !== itemTitle(item) && <p>{item.summary}</p>}
    {item.facts && item.facts.length > 0 && <dl>{item.facts.map((fact, index) =>
      <div key={index}><dt>{fact.label}</dt><dd>{fact.value}</dd></div>)}</dl>}
    {item.detail && <div className="jini-approval-detail" role="region" aria-label={item.detail.label} tabIndex={0}>
      <strong>{item.detail.label}</strong>
      <div className="jini-approval-detail-value">{item.detail.value}</div>
    </div>}
    {item.toolId && <details><summary>{t('Technical details')}</summary><code>{item.toolId}</code></details>}
  </>;
}

function ChoiceFields({ card, interactive, send, t }: Omit<Fields, 'card'> & { card: Choice }): ReactNode {
  const form = createApprovalChoiceForm({ card });
  if (!form) return <div role="status">{t('The choices for {target} are unavailable.', { target: itemTitle(card) })}</div>;
  return <><ApprovalDetails item={card} t={t} /><QuestionForm form={form} interactive={interactive} onSubmit={(_text, answers) => {
    const value = answers[form.questions[0]!.id];
    if (typeof value === 'string') void send({ kind: 'choice', value });
  }} /></>;
}
