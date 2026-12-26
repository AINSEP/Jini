import { agentHandle } from "@jini-ai/core/agent-handles";
import type { Translate } from "@jini-ai/core/text";
import type { MouseEvent, ReactNode } from "react";
import type { AdminWidgetType, WidgetTypeOption } from "../../models.js";
import { widgetTypeLabel } from "../../rules.js";
import { WidgetRegionEditorHeaderActions } from "./WidgetRegionEditorHeaderActions.js";

/** @file The header block of each widgets page — markup only, moved out of the page components so each
 * page function stays within the size limit. State and translation arrive as props. */

/** Every editor uses the short visible “← Back” label (owner, 2026-09-22).
 * Compose “Back: destination” from existing translation keys: no new locale phrase is
 * needed, and the accessible name retains the visible label (WCAG 2.5.3). */
function WidgetBackLink({ t, href, destination, handle, agentLabel, onClick }: {
  t: Translate; href: string; destination: string; handle: string; agentLabel: string;
  onClick?: ((event: MouseEvent<HTMLAnchorElement>) => void) | undefined;
}) {
  return (
    <div className="page-header-lead">
      <a className="btn-secondary" href={href} onClick={onClick}
        aria-label={`${t("Back")}: ${t(destination)}`}
        {...agentHandle({ handle }, { role: "link", label: agentLabel })}>
        ← {t("Back")}
      </a>
    </div>
  );
}

/** Back link, title and the bind-a-region control of the regions list. */
export function WidgetRegionsHeader({ t, headerActions, newRegionKey, setNewRegionKey, binding, bind }: { t: Translate; headerActions: ReactNode; newRegionKey: string; setNewRegionKey: (value: string) => void; binding: boolean; bind: () => void }, _optional: Record<string, never> = {}) {
  // `page-header-split` (`styles.css`) — same shared idiom every editor with a back button
  // now uses: back link alone at the left rail, title block centred. This screen's own
  // right-rail action isn't a Save button but the bind-a-region control (input + Bind
  // button); `.page-header-actions` treats it exactly the same way (owner, 2026-09-22 — the
  // back link used to float above the header entirely, uncoordinated with the title, and
  // read "← Widgets"; it now reads the shared "← Back" every other editor got in the same
  // pass).
  return (
    <div
      className="page-header page-header-split"
      {...agentHandle({ handle: "widget-regions-header" }, {
        role: "region",
        label: "Widget Regions header — the back link, the screen's title, and the bind-a-region control",
      })}
    >
      <WidgetBackLink t={t} href="/admin/widgets" destination="Widgets" handle="widget-regions-back" agentLabel="Back to Widgets" />
      <div className="page-header-text">
        <p className="page-kicker">{t("Content")}</p>
        <h1 className="page-title">{t("Widget Regions")}</h1>
        <p className="page-description">
          {t(
            'A region is a theme-declared placement area (e.g. "header", "footer", "sidebar"). Bind a region by its key to start placing widgets in it.',
          )}
        </p>
      </div>
      <div className="page-header-actions page-actions">
        {headerActions}
        {/* One group, so a wrapping row keeps the key field beside its own Bind button instead
            of beside Publish (mobile sweep 2026-10-07). */}
        <div className="widget-regions-bind">
          <input
            value={newRegionKey}
            onChange={(e) => setNewRegionKey(e.target.value)}
            placeholder={t("e.g. {example}").replace("{example}", "footer")}
            {...agentHandle({ handle: "widget-regions-new-key" }, { role: "field", label: "New region key to bind, e.g. footer" })}
          />
          <button
            onClick={bind}
            disabled={binding || !newRegionKey.trim()}
            {...agentHandle({ handle: "widget-regions-bind" }, { role: "button", label: "Bind this region key" })}
          >
            {binding ? t("Binding…") : t("Bind region")}
          </button>
        </div>
      </div>
    </div>
  );
}

/** Title and the create controls of the widgets library. */
export function WidgetsLibraryHeader({ t, headerActions, createType, setCreateType, widgetTypes }: { t: Translate; headerActions: ReactNode; createType: AdminWidgetType; setCreateType: (type: AdminWidgetType) => void; widgetTypes: readonly WidgetTypeOption[] }) {
  return (
    <div className="page-header">
      <div className="page-header-text">
        <p className="page-kicker">{t("Content")}</p>
        <h1 className="page-title">{t("Widgets")}</h1>
        <p className="page-description">
          {t("Create reusable content blocks and place them into your theme's widget regions.")}
        </p>
      </div>
      <div className="page-actions">
        {headerActions}
        <a
          href="/admin/widgets/regions"
          {...agentHandle({ handle: "widgets-regions-link" }, { role: "link", label: "Go to Widget Regions" })}
        >
          {t("Regions →")}
        </a>
        <select
          value={createType}
          onChange={(e) => setCreateType(e.target.value as AdminWidgetType)}
          aria-label={t("Widget type to create")}
          {...agentHandle({ handle: "widgets-create-type" }, { role: "field", label: "Widget type to create" })}
        >
          {widgetTypes.map((o) => (
            <option key={o.value} value={o.value}>
              {widgetTypeLabel({ widgetType: o.value, types: widgetTypes }, { t })}
            </option>
          ))}
        </select>
        <a
          className="btn-primary"
          href={`/admin/widgets/new?type=${createType}`}
          {...agentHandle({ handle: "widgets-add-new" }, { role: "link", label: "Create a new widget of the selected type" })}
        >
          {t("Add New")}
        </a>
      </div>
    </div>
  );
}

/** Editors keep Back, title and Save in separate rails (owner, 2026-09-22).
 * Shared page-header-split CSS also retains the narrow-screen title/action stacking.
 * Back stays first in the DOM and tab order, followed by the title and Save/status.
 * Widgets have no separate editor-action-row: page-header-actions keeps Save in
 * the right rail and supplies its narrow-container row, as in the original editors. */
function WidgetEditorHeader({ t, title, description, handle, agentLabel, backLink, actions }: {
  t: Translate; title: ReactNode; description: string; handle: string; agentLabel: string; backLink: ReactNode; actions: ReactNode;
}) {
  return (
    <div className="page-header page-header-split"
      {...agentHandle({ handle }, { role: "region", label: agentLabel })}>
      {backLink}
      <div className="page-header-text">
        <p className="page-kicker">{t("Content")}</p>
        <h1 className="page-title">{title}</h1>
        <p className="page-description">{t(description)}</p>
      </div>
      {actions}
    </div>
  );
}

/** Back link, title and Save of the widget instance editor. */
export function WidgetInstanceEditorHeader({ t, isNew, message, error, saving, inTrash, save, onBackClick }: { inTrash?: boolean | undefined; t: Translate; isNew: boolean; message: string | null; error: string | null; saving: boolean; save: () => void; onBackClick: (event: MouseEvent<HTMLAnchorElement>) => void }, _optional: Record<string, never> = {}) {
  return (
    <WidgetEditorHeader t={t} title={t(isNew ? "New widget" : "Edit widget")}
      description="Configure this widget's title and settings."
      handle="widget-instance-header" agentLabel="Widget editor header — the back link, the widget's title, and the Save button"
      backLink={<WidgetBackLink t={t} href="/admin/widgets" destination="Widgets" handle="widget-instance-back" agentLabel="Back to Widgets" onClick={onBackClick} />}
      actions={<WidgetRegionEditorHeaderActions message={message} error={error} saving={saving} disabled={inTrash} onSave={save} t={t} handle="widget-instance-save" agentLabel="Save this widget" />} />
  );
}

/** Back link, title and Save of the region editor. */
export function WidgetRegionEditorHeader({ t, regionKey, message, error, saving, onSave }: { t: Translate; regionKey: string; message: string | null; error: string | null; saving: boolean; onSave: () => void }) {
  return (
    <WidgetEditorHeader t={t} title={<>{t("Region:")} {regionKey}</>}
      description="Manage which widgets appear in this region and their order."
      handle="widget-region-editor-header" agentLabel="Widget region editor header — the back link, the region's title, and the Save button"
      backLink={<WidgetBackLink t={t} href="/admin/widgets/regions" destination="Regions" handle="widget-region-editor-back" agentLabel="Back to Widget Regions" />}
      actions={<WidgetRegionEditorHeaderActions message={message} error={error} saving={saving} onSave={onSave} t={t} handle="widget-region-editor-save" agentLabel="Save this region's placements" />} />
  );
}
