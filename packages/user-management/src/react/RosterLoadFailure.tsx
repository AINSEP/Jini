import type { Translate } from "@jini-ai/core/text";

export function RosterLoadFailure({ title, detail, retry, t }: {
  title: string;
  detail: string;
  retry: { run: () => void; pending: boolean } | undefined;
  t: Translate;
}) {
  return (
    <div className="notice error">
      <h1>{title}</h1>
      <p role="alert">{detail}</p>
      {retry ? <button type="button" className="btn-secondary" disabled={retry.pending} onClick={retry.run}>
        {t(retry.pending ? "Trying again…" : "Try again")}
      </button> : null}
    </div>
  );
}
