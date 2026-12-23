import { useCallback, useEffect, useRef, type RefObject } from 'react';
import { A2UI_RENDER_RECEIPT_PROPERTY, buildRenderReceiptMessage, type A2uiInterpreter, type A2uiRenderReport } from '@jini-ai/protocol/a2ui';
import type { Clock } from '@jini-ai/core/primitives';
import type { ChatChartDrawOutcome, ChatSurfaceRegistry, ExpectChartDraw } from '../surfaces.js';
import type { A2uiSurfaceCardProps } from './A2uiSurfaceCard.js';

export interface UseRenderReceiptInput {
  readonly interpreter: A2uiInterpreter;
  readonly surfaceId: string | undefined;
  /** An ended run has no tool call left to hear a receipt, so reopening a chat posts none. */
  readonly runStreaming: boolean;
  /** Whether this render drew a root component. */
  readonly mounted: boolean;
  /** Set while the latest applied message was refused; that refusal is relayed instead. */
  readonly refusedRef: RefObject<boolean> | undefined;
  readonly cardRef: RefObject<HTMLDivElement | null>;
  readonly runId: string | undefined;
  readonly onAgentAction: A2uiSurfaceCardProps['onAgentAction'];
  readonly clock: Clock;
  readonly registry: Pick<ChatSurfaceRegistry, 'resolveById'>;
  /** Whether the host bound the provider that lets charts say what they drew. */
  readonly chartsReport: boolean;
}

/** One report for all the charts in a surface. @complexity O(charts). */
function reportOf(outcomes: readonly (ChatChartDrawOutcome | undefined)[]): A2uiRenderReport {
  const reasons = outcomes.flatMap((outcome) => outcome?.renderStatus === 'table' ? [outcome.reason] : []);
  return reasons.length === 0 ? { renderStatus: 'drawn' } : { renderStatus: 'table', reason: reasons.join(' ') };
}

/** A chart that fell back to its table is mounted too. If charts cannot report, no surface with a
 * registry component may be called drawn. @complexity O(components). */
function isDrawKnown({ interpreter, registry, chartsReport }: UseRenderReceiptInput, surfaceId: string): boolean {
  if (chartsReport) return true;
  const components = [...(interpreter.getSurface({ surfaceId })?.components.values() ?? [])];
  return !components.some(({ component }) => registry.resolveById({ id: component }));
}

/** The drawn surface that asked for a receipt and has not had one from this card. */
function unreportedSurfaceOf({ interpreter, surfaceId, mounted, runStreaming }: UseRenderReceiptInput, sent: string | undefined): string | undefined {
  if (!runStreaming || !mounted || !surfaceId || surfaceId === sent) return undefined;
  const properties = interpreter.getSurface({ surfaceId })?.surfaceProperties;
  return properties?.[A2UI_RENDER_RECEIPT_PROPERTY] === true ? surfaceId : undefined;
}

/** No refusal, and no missing, circular or unrenderable part standing in for content. */
function isDrawnCleanly({ refusedRef, cardRef }: UseRenderReceiptInput): boolean {
  return !refusedRef?.current && !cardRef.current?.querySelector('[data-a2ui-status]');
}

/**
 * Tells the agent, once, that a surface which asked for a receipt is on screen: after every chart in
 * it has settled, and only when no part is a placeholder. A receipt is not the person's action, so
 * it never touches the card's delivery notices and a failed send is dropped: the tool call then
 * reports the draw as unconfirmed.
 *
 * @returns The `DrawReportProvider` value for the surface's charts.
 */
export function useRenderReceipt(input: UseRenderReceiptInput): ExpectChartDraw {
  const draws = useRef(new Set<Promise<ChatChartDrawOutcome | undefined>>());
  const sentFor = useRef<string | undefined>(undefined);
  const expectDraw = useCallback(() => {
    let resolve!: (outcome: ChatChartDrawOutcome | undefined) => void;
    const draw = new Promise<ChatChartDrawOutcome | undefined>((settle) => { resolve = settle; });
    draws.current.add(draw);
    return (outcome?: ChatChartDrawOutcome) => {
      if (!outcome) draws.current.delete(draw);
      resolve(outcome);
    };
  }, []);

  // No dependency list: a chart can mount on any later render, and the cleanup drops a wait that a
  // newer render has replaced. Chart effects run before this one, so they are already in `draws`.
  useEffect(() => {
    const surfaceId = unreportedSurfaceOf(input, sentFor.current);
    const { onAgentAction, runId, clock } = input;
    if (!surfaceId || !onAgentAction || !isDrawKnown(input, surfaceId)) return undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let live = true;
    void Promise.all([...draws.current]).then((outcomes) => {
      // A task later, so a re-render scheduled by this commit's effects cancels this wait first.
      timer = setTimeout(() => {
        if (!live || !isDrawnCleanly(input)) return;
        sentFor.current = surfaceId;
        const message = buildRenderReceiptMessage({ surfaceId, timestamp: new Date(clock.nowMs()).toISOString(), report: reportOf(outcomes) });
        try {
          void Promise.resolve(onAgentAction(runId, message)).catch(() => undefined);
        } catch {
          // A receipt is best effort, including when the host throws before returning a promise.
        }
      }, 0);
    });
    return () => { live = false; clearTimeout(timer); };
  });
  return expectDraw;
}
