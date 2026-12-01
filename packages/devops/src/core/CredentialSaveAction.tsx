import { agentHandle } from "@jini-ai/core/agent-handles";
import type { Translate } from "@jini-ai/core/text";

/** Keep Save and its live error together in both credential forms. */
export function CredentialSaveAction({ className, ready, saving, error, save, handle, label, t }: {
  className: string;
  ready: boolean;
  saving: boolean;
  error: string | null;
  save: () => Promise<void>;
  handle: string;
  label: string;
  t: Translate;
}, _optional = {}) {
  return (
    <div className={className}>
      <button type="button" disabled={!ready || saving} onClick={() => void save()}
        {...agentHandle({ handle }, { role: "button", label })}>
        {saving ? t("Saving…") : t("Save")}
      </button>
      {error ? <p className="save-error" role="alert">{error}</p> : null}
    </div>
  );
}
