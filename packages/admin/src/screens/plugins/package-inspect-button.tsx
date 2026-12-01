import type { ReactElement } from "react";
import { agentHandle } from "@jini-ai/core/agent-handles";
import type { Translate } from "@jini-ai/core/text";
import { EyeIcon } from "./agent-plugins-visuals.js";

/** Both plugin row families open package files with the same labelled control. */
export function PackageInspectButton({ onInspect, t, displayName, agentHandleBase, className }: {
  onInspect: () => void;
  t: Translate;
  displayName: string;
  agentHandleBase: string;
  className: string;
}, _optional = {}): ReactElement {
  return (
    <button
      type="button"
      className={className}
      onClick={onInspect}
      aria-label={`${t("Inspect package files")} — ${displayName}`}
      {...agentHandle({ handle: `${agentHandleBase}-inspect` }, { role: "button", label: `Inspect the "${displayName}" package files` })}
    >
      <EyeIcon />
    </button>
  );
}
