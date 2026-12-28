import { useI18n } from '../../../i18n/context.js';
import { notificationCountMessages as copy } from '../../../i18n/dictionaries/shared-ui.js';

export interface NotificationCountBadgeProps {
  count: number;
  useI18nHook?: typeof useI18n;
}

const maximumVisibleCount = 99;

/** Announce the complete count while keeping the visible number compact. */
export function NotificationCountBadge({ count, useI18nHook = useI18n }: NotificationCountBadgeProps) {
  const { t, locale } = useI18nHook();
  const total = Math.trunc(count);
  // Unknown and nonpositive values should stay out of both the layout and the accessibility tree.
  if (!Number.isFinite(total) || total <= 0) return null;
  const format = new Intl.NumberFormat(locale);
  const spoken = t(total === 1 ? copy.singular : copy.plural, { count: format.format(total) });
  const visible = total > maximumVisibleCount
    ? t(copy.capped, { count: format.format(maximumVisibleCount) })
    : format.format(total);
  return <span className="jini-notification-count" role="img" aria-label={spoken}>
    <span aria-hidden="true">{visible}</span>
  </span>;
}
