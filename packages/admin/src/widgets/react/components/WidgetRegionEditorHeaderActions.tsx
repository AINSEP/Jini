import { agentHandle } from "@jini-ai/core/agent-handles";

/** Save/status rail shared by widget and region editors. Back links stay in the lead rail
 * so the title remains between navigation and actions in DOM and keyboard order. */
export function WidgetRegionEditorHeaderActions({
  message,
  error,
  saving,
  disabled,
  onSave,
  handle,
  agentLabel,
  t = (key: string) => key,
}: {
  message: string | null;
  error: string | null;
  saving: boolean;
  disabled?: boolean | undefined;
  onSave: () => void;
  handle: string;
  agentLabel: string;
  /** Translator closure — see `WidgetRegionEditor()`'s own `t`. Optional (identity default) since
   *  this component is exported and unit-tested directly without one. */
  t?: ((key: string) => string) | undefined;
}) {
  return (
    <div className="page-header-actions page-actions">
      {message ? <span className="save-ok">{message}</span> : null}
      {error ? (
        <span className="save-error" role="alert">
          {error}
        </span>
      ) : null}
      <button
        onClick={onSave}
        disabled={saving || disabled}
        {...agentHandle({ handle }, { role: "button", label: agentLabel })}
      >
        {saving ? t("Saving…") : t("Save")}
      </button>
    </div>
  );
}

