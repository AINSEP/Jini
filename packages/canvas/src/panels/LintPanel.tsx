import { useEffect, useState } from 'react';
import type { CanvasLintCoverage, CanvasLintFinding, CanvasScreenLint } from '../contracts.js';
import type { DesignCommandInput } from '../schemas.js';

type LintInput = DesignCommandInput<'design.screen.lint'>;
type LintTarget = { readonly screenId: string; readonly handle: string };

export interface LintPanelProps {
  readonly scope: (LintInput & { readonly revision: number }) | null;
  readonly lint: (input: LintInput, options: { readonly signal: AbortSignal }) => Promise<CanvasScreenLint>;
  /** Confirm the handle identifies one selectable element on the current board revision. */
  readonly canJump: (target: LintTarget) => boolean;
  readonly onJump: (target: LintTarget) => void;
  readonly screenLabel: (screenId: string) => string;
  readonly labels: {
    readonly title: string;
    readonly emptyScope: string;
    readonly pending: string;
    readonly failure: string;
    readonly retry: string;
    readonly noFindings: string;
    readonly truncated: string;
    readonly source: Readonly<Record<CanvasLintCoverage['source'], string>>;
    readonly coverageUnavailable: string;
    readonly contrastSkipped: string;
    readonly auditSkipped: string;
    readonly severity: Readonly<Record<CanvasLintFinding['severity'], string>>;
    readonly jump: (handle: string) => string;
    readonly jumpUnavailable: string;
  };
}

type Group = { coverage?: CanvasLintCoverage; findings: CanvasLintFinding[] };

function groupByScreen({ coverage, findings }: CanvasScreenLint) {
  const groups = new Map<string, Group>(coverage.map(row => [row.screenId, { coverage: row, findings: [] }]));
  for (const finding of findings) {
    // Broken links can refer to a missing screen with no coverage row.
    const group = groups.get(finding.screenId) ?? { findings: [] };
    group.findings.push(finding);
    groups.set(finding.screenId, group);
  }
  return groups;
}

const blockedAddresses: ReadonlySet<string> = new Set([
  'canvas.lint.duplicate-handle', 'canvas.lint.unsafe-handle', 'canvas.lint.unstable-handle',
]);

type Presentation = Pick<LintPanelProps, 'labels' | 'screenLabel' | 'canJump' | 'onJump'>;
type Labels = LintPanelProps['labels'];

function Coverage({ coverage, labels }: { coverage: CanvasLintCoverage | undefined; labels: Labels }) {
  // A missing coverage row supplies no evidence that any checks ran.
  if (!coverage) return <p>{labels.coverageUnavailable}</p>;
  return <ul>
    <li>{labels.source[coverage.source]}</li>
    {!coverage.contrast && <li>{labels.contrastSkipped}</li>}
    {!coverage.audit && <li>{labels.auditSkipped}</li>}
  </ul>;
}

function Findings({ group, screenId, labels, canJump, onJump }: Omit<Presentation, 'screenLabel'> & {
  group: Group; screenId: string;
}) {
  // A diagnostic about a handle applies to every finding with that address on this screen.
  const blocked = new Set(group.findings.filter(row => blockedAddresses.has(row.code)).map(row => row.handle));
  return <ul>
    {group.findings.map(({ handle, severity, message }, index) => {
      const target = handle === undefined ? undefined : { screenId, handle };
      const disabled = !target || blocked.has(handle) || !canJump(target);
      return <li key={index}>
        <p>{labels.severity[severity]} · {message}</p>
        {target && <button type="button" disabled={disabled} onClick={() => onJump(target)}>
          {labels.jump(target.handle)}
        </button>}
        {disabled && <span>{labels.jumpUnavailable}</span>}
      </li>;
    })}
  </ul>;
}

function LintResults({ result, labels, screenLabel, canJump, onJump }: Presentation & { result: CanvasScreenLint }) {
  return <>
    {result.truncated && <p role="status">{labels.truncated}</p>}
    {result.findings.length === 0 && <p>{labels.noFindings}</p>}
    {[...groupByScreen(result)].map(([screenId, group]) => <section key={screenId} aria-label={screenLabel(screenId)}>
      <h4>{screenLabel(screenId)}</h4>
      <Coverage coverage={group.coverage} labels={labels} />
      <Findings group={group} screenId={screenId} labels={labels} canJump={canJump} onJump={onJump} />
    </section>)}
  </>;
}

type ReadState = { readonly result: CanvasScreenLint } | { readonly failed: true } | null;

function LintRead({ scope, lint, ...presentation }: LintPanelProps & { scope: NonNullable<LintPanelProps['scope']> }) {
  const { boardId, screenId, revision } = scope;
  const { labels } = presentation;
  const [state, setState] = useState<ReadState>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    setState(null);
    async function read() {
      try {
        const result = await lint({ boardId, ...(screenId === undefined ? {} : { screenId }) }, { signal });
        // An executor callback may complete after cancellation or return an obsolete revision.
        if (signal.aborted) return;
        setState(result.revision === revision ? { result } : { failed: true });
      } catch {
        // Display host copy for active failures and discard errors from superseded reads.
        if (!signal.aborted) setState({ failed: true });
      }
    }
    void read();
    return () => controller.abort();
  }, [lint, boardId, screenId, revision, attempt]);

  if (!state) return <p role="status">{labels.pending}</p>;
  if ('failed' in state) return <>
    <p role="alert">{labels.failure}</p>
    <button type="button" onClick={() => setAttempt(value => value + 1)}>{labels.retry}</button>
  </>;
  return <LintResults result={state.result} {...presentation} />;
}

/** Present lint findings for the host's current board or screen revision. */
export function LintPanel(props: LintPanelProps) {
  const { scope, labels } = props;
  return <section aria-label={labels.title} style={{ overflowWrap: 'anywhere' }}>
    <h3>{labels.title}</h3>
    {/* Clear obsolete findings in the render that changes scope, before effects run. */}
    {scope ? <LintRead key={JSON.stringify([scope.boardId, scope.screenId, scope.revision])} {...props} scope={scope} />
      : <p>{labels.emptyScope}</p>}
  </section>;
}
