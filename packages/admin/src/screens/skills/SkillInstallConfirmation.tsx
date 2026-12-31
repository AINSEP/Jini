import { useConfirmationCopy } from "../../locales/confirmation-copy.hooks.js";
import { agentHandle } from "@jini-ai/core/agent-handles";
import type { SkillDialogClassNames, SkillFailureHost, SkillInstallConfirmationHooks, SkillInstallView } from "./skills-screen.types.js";
import { ErrorNotice } from "../../react/kit.js";
import { skillFailure } from "./skill-failure.js";

/** `locale` is the caller's admin locale (the dock and the Skills page each resolve one); English when omitted. */
export function SkillInstallConfirmation({ install, locale = "en", hooks, failureHost, classNames: cx, useConfirmationCopyHook = useConfirmationCopy }: {
  install: SkillInstallView;
  locale?: string;
  hooks: SkillInstallConfirmationHooks;
  failureHost: SkillFailureHost;
  classNames: SkillDialogClassNames;
  useConfirmationCopyHook?: typeof useConfirmationCopy;
}) {
  const confirmation = hooks.useSkillInstallConfirmation(install);
  const tr = useConfirmationCopyHook(locale);
  const describeFailure = (message: string) => skillFailure({ ...failureHost, error: install.cause ?? new Error(message), message, t: tr, time: install.failedAt });
  // A read failure has no confirmation dialog. Keep it in a compact, dismissible row;
  // a bare notice inherits the dock's flex: 1 rule and consumes half the transcript.
  if (!install.pending) {
    if (!install.error) return null;
    const failure = describeFailure(install.error);
    return (
      <div className={`${cx.noticeError} jini-skills-install-error`} role="alert">
        <ErrorNotice failure={failure} t={tr} role="status" className="jini-skills-install-details" />
        <button type="button" className={cx.buttonSecondary} onClick={install.cancel} aria-label={tr("Dismiss")}>{tr("Dismiss")}</button>
      </div>
    );
  }
  const failure = install.error ? describeFailure(install.error) : null;
  return (
    <div className={cx.dialogBackdrop} onClick={install.cancel}>
      <div ref={confirmation.dialogRef} className={`${cx.dialog} jini-skills-confirm-dialog`} role="dialog" aria-modal="true" aria-label={tr("Install skill")} aria-busy={install.busy} onClick={confirmation.onDialogClick}>
        <h2>{tr("Install skill?")}</h2>
        <p className="jini-skills-confirm-source">{tr(confirmation.source)}</p>
        <p>{tr("Review instructions from sources you trust. Installation runs no code.")}</p>
        {failure ? <ErrorNotice failure={failure} t={tr} /> : null}
        <span className={cx.editorActions}>
          <button type="button" className={cx.buttonSecondary} disabled={install.busy} onClick={install.cancel} {...agentHandle({ handle: "skills-install-cancel" }, { role: "button", label: tr("Cancel") })}>{tr("Cancel")}</button>
          <button type="button" className={cx.buttonPrimary} disabled={install.busy} onClick={confirmation.onConfirm} {...agentHandle({ handle: "skills-install-confirm" }, { role: "button", label: tr("Confirm install") })}>{tr("Confirm install")}</button>
        </span>
      </div>
    </div>
  );
}
