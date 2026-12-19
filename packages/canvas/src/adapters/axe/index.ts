import { ToolInputError } from '@jini-ai/core';
import type { CanvasA11yViolation, CanvasLintPort } from '../../ports.js';
import { captureDeadline } from '../browser-capture/deadline.js';
import { createCaptureFrame, loadCaptureFrame, type CaptureViewport } from '../browser-capture/frame.js';

export interface AxeNodeResult {
  /** CSS selectors for the failing node, for example `['[data-agent-element="hero"]']`. */
  readonly target?: readonly string[];
  readonly html?: string;
  readonly failureSummary?: string;
}

export interface AxeViolationResult {
  readonly id: string;
  readonly impact?: string | null;
  readonly help?: string;
  readonly helpUrl?: string;
  readonly nodes?: readonly AxeNodeResult[];
}

export interface AxeResults {
  readonly violations: readonly AxeViolationResult[];
}

/** The part of axe-core's surface this adapter uses. Pass the unmodified axe-core module. */
export interface AxeRunner {
  run(context?: unknown, options?: unknown): Promise<AxeResults>;
}

export interface AxeLintScreen {
  /** Authorized, script-free HTML at one exact revision. */
  readonly html: string;
  readonly viewport: CaptureViewport;
}

export interface AxeLintEnvironment {
  readonly document: Document;
  /** The host alone resolves the authorized screen and revision. */
  readonly resolveScreen: (required: { readonly screenId: string }, options: { readonly signal: AbortSignal }) => AxeLintScreen | Promise<AxeLintScreen>;
  /** Installed axe-core, injected so this subpath never assumes it is present. */
  readonly axe: AxeRunner;
  readonly options?: Readonly<Record<string, unknown>>;
}

export interface AxeLintLimits {
  readonly timeoutMs?: number;
}

export type AxeAudit = NonNullable<CanvasLintPort['audit']>;

const DEFAULT_TIMEOUT_MS = 15_000;

function timeout(value: number | undefined): number {
  if (value === undefined) return DEFAULT_TIMEOUT_MS;
  if (!Number.isSafeInteger(value) || value < 1) throw new ToolInputError({ message: 'Lint limits must be positive integers. Details: canvas.lint.limits' });
  return value;
}

type Impact = NonNullable<CanvasA11yViolation['impact']>;

function impact(value: string | null | undefined): Impact | undefined {
  return value === 'minor' || value === 'moderate' || value === 'serious' || value === 'critical' ? value : undefined;
}

function handleOf(node: AxeNodeResult | undefined): string | undefined {
  const source = [...(node?.target ?? []), node?.html ?? ''].join(' ');
  // Targets are selectors (`[data-agent-element="hero"]`); snippets may stop at the opening `>`.
  const match = /data-agent-element\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s\]>]+))/u.exec(source);
  return match?.slice(1).find(value => value !== undefined)?.trim();
}

function violation(result: AxeViolationResult, node: AxeNodeResult | undefined): CanvasA11yViolation {
  const handle = handleOf(node);
  const mapped = impact(result.impact);
  const message = [result.help?.trim() || `The axe rule "${result.id}" reported a problem.`, node?.failureSummary].filter(Boolean).join(' ');
  return {
    id: result.id,
    message,
    ...(mapped ? { impact: mapped } : {}),
    ...(handle ? { handle } : {}),
    ...(result.helpUrl ? { helpUrl: result.helpUrl } : {}),
  };
}

/** One finding per violating node, so a rule that fails several elements names each of them. */
function violations(results: AxeResults): CanvasA11yViolation[] {
  return results.violations.flatMap(result => {
    const nodes = result.nodes ?? [];
    return nodes.length === 0 ? [violation(result, undefined)] : nodes.map(node => violation(result, node));
  });
}

/** Run an injected axe-core over the same offline, script-free frame capture uses. */
export function createAxeAudit(environment: AxeLintEnvironment, options: AxeLintLimits = {}): AxeAudit {
  const timeoutMs = timeout(options.timeoutMs);
  return async ({ screenId }, { signal } = {}) => {
    const deadline = captureDeadline(timeoutMs, signal === undefined ? {} : { signal });
    try {
      deadline.check();
      const screen = await deadline.wait(Promise.resolve(environment.resolveScreen({ screenId }, { signal: deadline.signal })));
      const frame = createCaptureFrame({ document: environment.document, html: screen.html, viewport: screen.viewport });
      try {
        const doc = await loadCaptureFrame({ body: environment.document.body, frame, deadline });
        deadline.check();
        const results = await deadline.wait(environment.axe.run(doc.documentElement, environment.options ?? {}));
        return violations(results);
      } finally {
        frame.remove();
      }
    } finally {
      deadline.dispose();
    }
  };
}
