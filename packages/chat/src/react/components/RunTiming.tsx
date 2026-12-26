import { readRunTiming, RUN_TIMING_EVENT, savedRunTimings } from '../../core/run-timing.js';
import type { ChatMessage } from '../../core/messages.js';
import { useI18n } from '../hooks/context.js';

export function RunTiming({ message, useI18nHook = useI18n }: { message: ChatMessage; useI18nHook?: typeof useI18n }) {
  const { t, locale } = useI18nHook();
  const event = message.events?.findLast(event => event.kind === 'ext' && event.name === RUN_TIMING_EVENT);
  const timing = event?.kind === 'ext' ? readRunTiming(event.data) : undefined;
  // The per-attempt record is the fuller account, so only one timing panel is shown.
  if (!timing || savedRunTimings(message.events).length > 0) return null;

  return <TimingDetails timing={timing} queuedAt={message.createdAt} t={t} locale={locale} />;
}

function TimingDetails({ timing, queuedAt, t, locale }: {
  timing: NonNullable<ReturnType<typeof readRunTiming>>; queuedAt: number | undefined;
  t: ReturnType<typeof useI18n>['t']; locale: ReturnType<typeof useI18n>['locale'];
}) {
  const { startedAt, firstTokenAt, approvalWaitMs, tools, toolsTruncated } = timing;
  const clock = new Intl.DateTimeFormat(locale, { timeStyle: 'medium' });
  const duration = new Intl.NumberFormat(locale, { style: 'unit', unit: 'millisecond' });
  return <details className="jini-message-usage">
    <summary>{t('Run timing')}</summary>
    <dl>
      {queuedAt !== undefined && queuedAt >= 0 && queuedAt <= startedAt
        ? <><dt>{t('Queued')}</dt><dd>{clock.format(queuedAt)}</dd></> : null}
      <dt>{t('Started')}</dt><dd>{clock.format(startedAt)}</dd>
      {firstTokenAt === undefined ? null : <><dt>{t('Time to first token')}</dt><dd>{duration.format(firstTokenAt - startedAt)}</dd></>}
      {approvalWaitMs === undefined ? null : <><dt>{t('Approval wait')}</dt><dd>{duration.format(approvalWaitMs)}</dd></>}
      {tools.map(({ name, durationMs }, index) => <ToolTiming key={index} name={name || t('Tool')} time={duration.format(durationMs)} />)}
    </dl>
    {toolsTruncated ? <p>{t('Additional tool timings were omitted')}</p> : null}
  </details>;
}

function ToolTiming({ name, time }: { name: string; time: string }) {
  return <><dt>{name}</dt><dd>{time}</dd></>;
}
