import { agentHandle } from "@jini-ai/core/agent-handles";
import type { Translate } from "@jini-ai/core/text";
import type { AdminWidgetPlacement, WidgetTypeOption } from "../../models.js";
import { widgetTypeLabel } from "../../rules.js";

/** One placement of a region: reference state, enable toggle and the move / remove controls. */
export function RegionPlacementRow(
  { placement, rowName: distinctName, handle, widgetTypes, t, toggleEnabled, moveUp, moveDown, remove }: {
    placement: AdminWidgetPlacement;
    /** The widget's title, numbered when another placement shares it; names this row's controls. */
    rowName?: string; handle: string | undefined; widgetTypes: readonly WidgetTypeOption[]; t: Translate;
    toggleEnabled: (placementId: string) => void; moveUp: () => void; moveDown: () => void; remove: (placementId: string) => void;
  },
  _optional: Record<string, never> = {},
) {
  const rowName = distinctName ?? placement.widgetTitle ?? t("Untitled");
  return (
  <div className="menu-item-row">
    <div className="menu-item-fields">
      {placement.broken ? (
        <span className="widget-embed-node--broken">{t("⚠ Broken reference")}</span>
      ) : (
        <span>
          <strong>{placement.widgetTitle}</strong>
          {placement.widgetType ? (
            <>
              {" "}
              <span className="muted-cell">({widgetTypeLabel({ widgetType: placement.widgetType, types: widgetTypes }, { t })})</span>
            </>
          ) : null}
        </span>
      )}
      <label>
        <input
          type="checkbox"
          aria-label={`${t("Enabled")}: ${rowName}`}
          checked={placement.enabled}
          onChange={() => toggleEnabled(placement.placementId)}
          {...agentHandle({ handle: `${handle}-enabled` }, { role: "field", label: `Whether "${placement.widgetTitle}" is enabled` })}
        />
        {t("Enabled")}
      </label>
      <PlacementButton onClick={moveUp} label={t("Move up")} rowName={rowName} handle={`${handle}-move-up`} agentLabel={`Move "${placement.widgetTitle}" up`} icon="↑" />
      <PlacementButton onClick={moveDown} label={t("Move down")} rowName={rowName} handle={`${handle}-move-down`} agentLabel={`Move "${placement.widgetTitle}" down`} icon="↓" />
      <PlacementButton onClick={() => remove(placement.placementId)} label={t("Remove")} rowName={rowName} handle={`${handle}-remove`} agentLabel={`Remove "${placement.widgetTitle}" from this region`} icon="✕" />
    </div>
  </div>
  );
}

function PlacementButton({ onClick, label, rowName, handle, agentLabel, icon }: {
  onClick: () => void; label: string; rowName: string; handle: string; agentLabel: string; icon: string;
}) {
  return (
    <button className="tb-btn" onClick={onClick} title={label} aria-label={`${label}: ${rowName}`}
      {...agentHandle({ handle }, { role: "button", label: agentLabel })}>
      {icon}
    </button>
  );
}
