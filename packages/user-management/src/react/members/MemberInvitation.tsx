import { useRef, useState, type FormEvent } from 'react';
import type { Translate } from '@jini-ai/core/text';

type InviteResult = { delivered: boolean };

export function MemberInvitation({ send, t, describeError }: {
  send: (input: { email: string }) => Promise<InviteResult>;
  t: Translate;
  /** Each screen keeps its own error copy; this form stays free of either domain's rules. */
  describeError: (required: { error: unknown; fallback: string }) => string;
}) {
  const [email, setEmail] = useState('');
  const [status, setStatus] = useState<{ text: string; failed: boolean }>();
  const [pending, setPending] = useState(false);
  const sending = useRef(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    // Two submissions can arrive before the pending button state has rendered.
    if (sending.current) return;
    sending.current = true;
    setPending(true);
    setStatus(undefined);
    try {
      const result = await send({ email: email.trim() });
      if (!result.delivered) {
        // The service may skip an ineligible member or lack mail delivery.
        setStatus({ text: t('The invitation could not be delivered.'), failed: true });
        return;
      }
      setEmail('');
      setStatus({ text: t('Invitation sent.'), failed: false });
    } catch (error) {
      setStatus({ text: describeError({ error, fallback: t('The invitation could not be sent.') }), failed: true });
    } finally {
      sending.current = false;
      setPending(false);
    }
  }

  return (
    <form onSubmit={event => void submit(event)} className="card">
      <label>
        {t('Invite a member by email')}
        <input type="email" name="email" autoComplete="off" value={email} required maxLength={254}
          disabled={pending} onChange={event => setEmail(event.target.value)} />
      </label>
      <button type="submit" className="btn-primary" disabled={pending}>
        {pending ? t('Sending invitation…') : t('Send invitation')}
      </button>
      {status ? <p role={status.failed ? 'alert' : 'status'}>{status.text}</p> : null}
    </form>
  );
}
