import { useT } from '../hooks/context.js';

/** What the chat shows for a slow run when the host registers no `slow_running` renderer of its own. */
export function SlowRunNotice({ events, useTHook = useT }: { events: readonly unknown[]; useTHook?: typeof useT }) {
  const t = useTHook();
  const detail = (events.at(-1) as { detail?: unknown } | null | undefined)?.detail;
  return (
    <div className="jini-chat-pane__status" role="status">
      {t(typeof detail === 'string' && detail !== '' ? detail : 'Still working — this turn is taking longer than usual.')}
    </div>
  );
}
