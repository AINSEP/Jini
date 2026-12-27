import type { AgentEvent } from '@jini-ai/core/contracts/site/chat-core';
import { savedRunTimings, type RunTiming, type ToolTiming } from '../../core/run-timing.js';
import { useI18n } from '../hooks/context.js';

function elapsed(ms: number, locale: string): string {
  const seconds = ms >= 1000;
  return new Intl.NumberFormat(locale, {
    style: 'unit', unit: seconds ? 'second' : 'millisecond', maximumFractionDigits: 3,
  }).format(seconds ? ms / 1000 : ms);
}

function ToolTimingRow({ tool, useI18nHook = useI18n }: { tool: ToolTiming; useI18nHook?: typeof useI18n }) {
  const { t, locale } = useI18nHook();
  return <>
    <dt>{tool.name}</dt>
    <dd>{tool.endedAt === undefined ? t('No result was recorded for this call.') : elapsed(tool.endedAt - tool.startedAt, locale)}</dd>
  </>;
}

function AttemptTiming({ timing, useI18nHook = useI18n }: { timing: RunTiming; useI18nHook?: typeof useI18n }) {
  const { t, locale } = useI18nHook();
  const { startedAt, queuedAt, firstTokenAt, approvalWaitMs } = timing;
  const started = new Date(startedAt);
  return <dl>
    {queuedAt !== undefined && <><dt>{t('Queued')}</dt><dd>{elapsed(startedAt - queuedAt, locale)}</dd></>}
    <dt>{t('Started')}</dt><dd><time dateTime={started.toISOString()}>{started.toLocaleTimeString(locale)}</time></dd>
    {firstTokenAt !== undefined && <><dt>{t('First token')}</dt><dd>{elapsed(firstTokenAt - startedAt, locale)}</dd></>}
    {approvalWaitMs !== undefined && <><dt>{t('Approval wait')}</dt><dd>{elapsed(approvalWaitMs, locale)}</dd></>}
    {timing.tools.map(tool => <ToolTimingRow key={tool.id} tool={tool} useI18nHook={useI18nHook} />)}
  </dl>;
}

/** Compact by default so the answer and its usual actions stay at the forefront. */
export function RunTimingDetails({ events, inProgress, useI18nHook = useI18n }: { events: readonly AgentEvent[] | undefined; inProgress: boolean; useI18nHook?: typeof useI18n }) {
  const { t } = useI18nHook();
  if (inProgress) return null;
  const attempts = savedRunTimings(events);
  if (attempts.length === 0) return null;
  return <details className="jini-message-thinking">
    <summary>{t('Run timing')}</summary>
    {attempts.map((timing, index) => <section key={timing.runId}>
      {attempts.length > 1 && <strong>{t('Attempt {n}', { n: index + 1 })}</strong>}
      <AttemptTiming timing={timing} useI18nHook={useI18nHook} />
    </section>)}
  </details>;
}
