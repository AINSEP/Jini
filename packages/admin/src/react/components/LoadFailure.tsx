import { useOptionalAdminKit } from "../kit.js";

export interface LoadFailureProps {
  /** What failed, already translated. */
  readonly message: string;
  /** The original load failure for host diagnostics. */
  readonly error?: unknown;
  /** The server's own reason, as plain text. */
  readonly detail?: string | null | undefined;
  /** The screen's real reload. Without one, no button is drawn. */
  readonly onRetry?: (() => unknown) | undefined;
  readonly t: (key: string) => string;
  readonly className?: string | undefined;
  readonly useOptionalAdminKitHook?: typeof useOptionalAdminKit;
}

/**
 * A screen whose read failed: what failed, the server's reason and Try again. Draws the host kit's
 * `LoadFailureNotice` when it has one, so it matches the host's other panels.
 */
export function LoadFailure({ message, detail, error, onRetry, t, className = "notice error", useOptionalAdminKitHook = useOptionalAdminKit }: LoadFailureProps) {
  const HostNotice = useOptionalAdminKitHook()?.components.LoadFailureNotice;
  const reason = detail && detail !== message ? detail : undefined;
  if (HostNotice && onRetry) {
    return <HostNotice message={message} detail={reason} {...(error === undefined ? {} : { error })} onRetry={onRetry} size="page"
      retryLabel={t("Try again")} retryingLabel={t("Trying again…")} />;
  }
  return (
    <div className={className} role="alert">
      <p>{message}</p>
      {reason ? <p>{reason}</p> : null}
      {onRetry ? <button type="button" onClick={() => void onRetry()}>{t("Try again")}</button> : null}
    </div>
  );
}
