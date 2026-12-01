import type { ComponentProps, ReactNode } from "react";
import { Icon } from "../../../react/kit.js";

/** Shared markup only: the caller owns translation, retry state and dismissal timing. */
export function FolderNoticeFrame({ className, role, icon, label, children, dismiss }: {
  className: string;
  role: "status" | "alert";
  icon: ComponentProps<typeof Icon>["name"];
  label: ReactNode;
  children?: ReactNode;
  dismiss?: { label: string; onDismiss: () => void };
}) {
  return (
    <div className={`jini-folder-drop-notice ${className}`} role={role}>
      <span className="jini-folder-drop-notice__icon" aria-hidden="true"><Icon name={icon} size={14} /></span>
      <span className="jini-folder-drop-notice__label">{label}</span>
      {children}
      {dismiss ? (
        <button type="button" className="jini-folder-drop-notice__dismiss"
          onClick={dismiss.onDismiss} aria-label={dismiss.label}>
          <Icon name="close" size={12} />
        </button>
      ) : null}
    </div>
  );
}
