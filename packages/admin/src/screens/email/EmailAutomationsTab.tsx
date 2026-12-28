import type { EmailAutomationSummary, EmailSourceRef } from "@jini-ai/core/contracts/mail";
import { Chip, Loaded, Section, type Tone } from "./EmailParts.js";
import { t } from "./email-i18n.js";
import { useLoad, type EmailLoadApiError } from "./hooks/email-load.hooks.js";

function statusFor({ configured, enabled, readiness }: EmailAutomationSummary): { label: string; tone: Tone } {
  if (!configured) return { label: "Not configured", tone: "neutral" };
  if (!enabled) return { label: "Off", tone: "neutral" };
  return readiness.ready ? { label: "Ready", tone: "ok" } : { label: "Blocked", tone: "warning" };
}

function AutomationRow({ row, locale, open }: {
  row: EmailAutomationSummary; locale: string; open?: ((source: EmailSourceRef) => void) | undefined;
}) {
  const { label, tone } = statusFor(row);
  return (
    <li className="jini-admin-email-row">
      <strong>{row.label}</strong>
      <Chip tone={tone}>{t({ locale, key: label })}</Chip>
      {open && <button className="btn-secondary" type="button" aria-label={`${t({ locale, key: "Open automation" })} ${row.label}`} onClick={() => open({ senderId: row.senderId, sourceId: row.sourceId })}>
        {t({ locale, key: "Open automation" })}
      </button>}
    </li>
  );
}

/** The host supplies authenticated loading and, when available, its existing configuration route. */
export function EmailAutomationsTab({ load, locale, ApiError, open, useLoadHook = useLoad }: {
  load: () => Promise<{ automations: readonly EmailAutomationSummary[] }>;
  locale: string;
  ApiError: EmailLoadApiError;
  open?: (source: EmailSourceRef) => void;
  useLoadHook?: typeof useLoad;
}) {
  const { view, reload } = useLoadHook({ load, ApiError });
  return (
    <Section id="email-automations" title={t({ locale, key: "Email automations" })} hideTitle>
      <Loaded view={view} locale={locale} retry={reload}>
        {({ automations }) => automations.length === 0
          ? <p className="jini-field-hint">{t({ locale, key: "No email automations are available." })}</p>
          : <ul className="jini-admin-email-list">{automations.map(row =>
            <AutomationRow key={JSON.stringify([row.senderId, row.sourceId])} row={row} locale={locale} open={open} />)}</ul>}
      </Loaded>
    </Section>
  );
}
