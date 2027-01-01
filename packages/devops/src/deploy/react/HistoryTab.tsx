import type { ReactNode } from "react";
import type { AgentHandleOptions, AgentHandleProps } from "@jini-ai/core/agent-handles";
import { formatTimestamp } from "@jini-ai/core/text";
import type { PublishHistoryEntry } from "../site/static-publish/publish-history.js";

export type HistoryTabRun = Pick<PublishHistoryEntry,
  "kind" | "target" | "projectName" | "url" | "reachable" | "status" | "publishedAt" | "triggeredBy">;

export interface HistoryTabProps {
  readonly classes: { readonly tab: string; readonly card: string; readonly empty: string; readonly mark: string; readonly title: string; readonly body: string; readonly secondaryButton: string };
  useAdminLocaleHook: (
    required: Record<string, never>, optional?: Record<string, never>,
  ) => string;
  t: (required: { locale: string; key: string }, optional?: Record<string, never>) => string;
  historyIcon: ReactNode;
  /** The host owns history retrieval and can pass a snapshot of the recorded runs. */
  runs?: readonly HistoryTabRun[];
  loading?: boolean;
  error?: string | null;
  /** The IANA zone run times are shown in. Without it, the viewer's own. */
  viewerTimeZone?: string;
  publishHref: string;
  agentHandle: (
    required: { handle: string }, optional?: AgentHandleOptions,
  ) => AgentHandleProps;
}

function historyUrl(value: string): string | undefined {
  try {
    const url = new URL(value);
    if (url.protocol === "https:" || url.protocol === "http:") return url.href;
  } catch { /* Older browsers support URL construction but not URL.parse. */ }
}

function historyStatus(run: HistoryTabRun): string {
  // A provider can return a URL as soon as it accepts the request, before the site is live.
  if (run.status === "started") return "Accepted";
  if (run.reachable) return "Reachable";
  if (run.status === "uploaded") return "Uploaded";
  return run.status;
}

function HistoryRun({ run, text, viewerTimeZone }: { run: HistoryTabRun; text: (key: string) => string; viewerTimeZone: string }) {
  const href = historyUrl(run.url);
  return (
    <li style={{ overflowWrap: "anywhere" }}>
      <h3>{run.projectName}</h3>
      <p>{run.target} · {text(historyStatus(run))}</p>
      <p><time dateTime={run.publishedAt}>{formatTimestamp({ iso: run.publishedAt }, { viewerTimeZone })}</time> · {text(run.triggeredBy === "agent_tool" ? "Agent" : "Admin")}</p>
      {href && <p><a href={href}>{run.url}</a></p>}
    </li>
  );
}

function SuppliedHistory({ runs, loading, error, classes, text, viewerTimeZone }: HistoryTabProps & { text: (key: string) => string }) {
  const zone = viewerTimeZone ?? (Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC");
  const ordered = runs && [...runs].sort((a, b) => Date.parse(b.publishedAt) - Date.parse(a.publishedAt));
  let content: ReactNode;
  if (error) {
    content = <p role="alert" className={classes.body}>{error}</p>;
  } else if (loading) {
    content = <p role="status" className={classes.body}>{text("Loading publishing history…")}</p>;
  } else if (ordered?.length) {
    content = (
      <ol>
        {ordered.map((run, index) => (
          <HistoryRun key={JSON.stringify([run.kind, run.target, run.projectName, run.publishedAt, index])} run={run} text={text} viewerTimeZone={zone} />
        ))}
      </ol>
    );
  } else {
    content = <p className={classes.body}>{text("No deploys yet")}</p>;
  }
  return (
    <div className={classes.tab}>
      <div className={classes.card}>
        <h2 className={classes.title}>{text("Publishing history")}</h2>
        {content}
      </div>
    </div>
  );
}

/**
 * @file History tab — a real empty state, no fake data. There is no builds/deploys backend this
 * screen can reach by itself: the host owns retrieval and passes `runs`. The Full Site tab and
 * never-written deployment table reader were retired on 2026-10-03; without `runs` this placeholder
 * does not fetch plugin deploys or static publish history.
 *
 * ## Second pass (2026-08-15) — what changed and why
 *
 * It was two grey sentences centered in a tall blank card. That is what `.empty-state` gives you,
 * and it is the right default for a list that merely happens to be empty right now — Media with
 * nothing uploaded, Integrations with no webhooks. This tab without a host's history is a different
 * thing: it will not fill up by itself. An empty state for a durable condition has to do more than
 * say "nothing here", or it reads as an unfinished screen rather than an honest one.
 *
 * So: a mark, a title, one sentence about history availability, and a real next step pointing at
 * the publish screen. Publishing and history retrieval are independent host capabilities. What
 * the fallback deliberately does NOT do is draw an empty table header,
 * a filter bar, or a set of placeholder rows — scaffolding for data that has never existed would
 * imply a capability this instance does not have.
 */
export function HistoryTab(props: HistoryTabProps) {
  const { useAdminLocaleHook, t, historyIcon, publishHref, agentHandle, classes } = props;
  const locale = useAdminLocaleHook({});
  if (props.runs !== undefined || props.loading || props.error) {
    return <SuppliedHistory {...props} text={key => t({ locale, key })} />;
  }
  const historyUnavailable = t({ locale, key: "Publishing history is unavailable." });
  return (
    <div className={classes.tab}>
      <div
        className={classes.card}
        {...agentHandle({ handle: "deployment-history-empty" }, {
          role: "region",
          label: historyUnavailable,
        })}
      >
        <div className={classes.empty}>
          <span className={classes.mark}>
            {historyIcon}
          </span>
          {/* A real `<h2>`, not a styled `<p>`: this is the only heading in the tab's region, and a
              screen-reader user navigating by heading would otherwise find the tab panel empty of
              structure entirely (confirmed live — this tab's heading list was `H1` and nothing
              else). `.deployment-empty-title` supplies the size, so the element choice is free to
              be the semantically correct one. */}
          <h2 className={classes.title}>{t({ locale, key: "Publishing history" })}</h2>
          <p className={classes.body}>
            {historyUnavailable}
          </p>
          <a
            className={classes.secondaryButton}
            href={publishHref}
            {...agentHandle({ handle: "deployment-history-publish-link" }, {
              role: "link",
              label: "Open the Static Site tab to see how to publish today",
            })}
          >
            {t({ locale: locale, key: "See how to publish today" })}
          </a>
        </div>
      </div>
    </div>
  );
}
