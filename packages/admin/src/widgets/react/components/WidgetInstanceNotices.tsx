import { LoadFailure } from '../../../react/components/LoadFailure.js';
import type { AdminWidgetWhereUsed, AdminWidgetWhereUsedReference, WidgetsTranslate as Translate } from "../../models.js";
import { whereUsedSourceHref } from "../../rules.js";

function whereUsedKindLabel(kind: string, t: Translate): string {
  if (kind === "region") return t("Region area");
  return kind === "field" ? t("Field reference") : t("Inline embed");
}

/** Opens in a new tab so following a link cannot drop unsaved edits to this widget. */
function WhereUsedSourceName({ source }: { source: AdminWidgetWhereUsedReference }) {
  const href = whereUsedSourceHref(source);
  const name = source.title || source.sourceEntryId;
  return href ? <a href={href} target="_blank" rel="noreferrer">{name}</a> : <span>{name}</span>;
}
/** REQ-34/`ui.spec.md` §3.5 — rendered only when `references.length > 0`, before the config form. */
export function WhereUsedBanner(props: { whereUsed: AdminWidgetWhereUsed; t: Translate }) {
  const { t } = props;
  if (props.whereUsed.count === 0) return null;
  return (
    <div className="notice jini-widget-where-used-banner">
      <strong>
        {props.whereUsed.count === 1
          ? t("Used in 1 place:")
          : t("Used in {count} places:").replace("{count}", String(props.whereUsed.count))}
      </strong>
      <ul>
        {props.whereUsed.references.map((ref, i) => (
          <li key={i}>
            {whereUsedKindLabel(ref.kind, t)}: <WhereUsedSourceName source={ref} />
          </li>
        ))}
      </ul>
    </div>
  );
}

import type { WidgetInstanceGuard } from '../../rules.js';
/** Renders the notice for whichever guard applies — split from `widgetEditorGate` itself so the
 *  decision (data in, data out) and the rendering stay separately testable. */
export function WidgetInstanceGuardNotice({ guard, t, onRetry }: { guard: WidgetInstanceGuard; t: (key: string) => string; onRetry?: (() => unknown) | undefined }) {
  switch (guard.kind) {
    case "fetch-error":
      return <LoadFailure message={t("Could not load this widget.")} detail={guard.message} onRetry={onRetry} t={t} />;
    case "loading":
      return <div className="notice">{t("Loading widget…")}</div>;
    case "no-type":
      return <div className="notice error">{t("No widget type specified.")}</div>;
    case "unknown-type":
      return <div className="notice error">{t('Unknown widget type "')}{guard.widgetType}".</div>;
  }
}
