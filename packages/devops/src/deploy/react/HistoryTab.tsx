import type { ReactNode } from "react";
import type { AgentHandleOptions, AgentHandleProps } from "@jini-ai/core/agent-handles";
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

function HistoryRun({ run, text }: { run: HistoryTabRun; text: (key: string) => string }) {
  const href = historyUrl(run.url);
  return (
    <li>
      <h3>{run.projectName}</h3>
      <p>{run.target} · {text(historyStatus(run))}</p>
      <p><time dateTime={run.publishedAt}>{run.publishedAt}</time> · {text(run.triggeredBy === "agent_tool" ? "Agent" : "Admin")}</p>
      {href && <p><a href={href}>{run.url}</a></p>}
    </li>
  );
}

function SuppliedHistory({ runs, loading, error, classes, text }: HistoryTabProps & { text: (key: string) => string }) {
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
          <HistoryRun key={JSON.stringify([run.kind, run.target, run.projectName, run.publishedAt, index])} run={run} text={text} />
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

export function HistoryTab(props: HistoryTabProps) {
  const { useAdminLocaleHook, t, historyIcon, publishHref, agentHandle, classes } = props;
  const locale = useAdminLocaleHook({});
  if (props.runs !== undefined || props.loading || props.error) {
    return <SuppliedHistory {...props} text={key => t({ locale, key })} />;
  }
  // Hosts without history keep the explanatory empty state and its publishing link.
  return (
    <div className={classes.tab}>
      <div
        className={classes.card}
        {...agentHandle({ handle: "deployment-history-empty" }, {
          role: "region",
          label: "No deploys yet — history has nothing to show because no host is wired up to deploy from",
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
          <h2 className={classes.title}>{t({ locale: locale, key: "No deploys yet" })}</h2>
          <p className={classes.body}>
            {t({ locale: locale, key: "Nothing has been deployed from this screen — and nothing can be yet. Once a host is wired up, every build and deploy will be listed here with its outcome." })}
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
