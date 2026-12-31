import type { AdminWidget, AdminWidgetWhereUsed, WidgetsTranslate } from '../../models.js';
import type { AdminWidgetsPort } from '../../ports.js';
import { isReusableBlock } from '../../blocks.js';
import { BlockUses } from '../components/BlockUses.js';
import { useWidgetInstanceEditorView } from '../hooks/page-views.hooks.js';
import { WidgetInstanceEditorHeader } from '../components/WidgetPageHeaders.js';
import { useWidgetsOptions } from '../hooks/WidgetsPorts.hooks.js';

import { agentHandle } from "@jini-ai/core/agent-handles";
import { widgetTypeLabel } from "../../rules.js";
import { useWiredWidgetInstanceEditor } from "../hooks/use-widget-instance-editor.hooks.js";

/**
 * @file `WidgetInstanceEditorScreen` (`ui.spec.md` §2.2/§3.3/§4.3) — create/edit one widget
 * instance, `/admin/widgets/new?type=X` and `/admin/widgets/{id}` — markup only. Mirrors
 * `MenuEditor.tsx`'s editor-shell shape; config editing delegates to the shared
 * `WidgetConfigFields` (§3.4).
 *
 * State, the fetch, and save live in `../hooks/use-widget-instance-editor.hooks.ts`; the field-error
 * extraction, the known-type check, and the type label live in `../../rules.ts`.
 */

import { WhereUsedBanner, WidgetInstanceGuardNotice } from '../components/WidgetInstanceNotices.js';

export interface WidgetInstanceEditorProps {
  widgetId: string | null;
  widgetType: string | null;
  /**
   * Dependency injection seam for tests — the same convention `Posts.tsx`'s `usePostsHook` uses.
   * Defaulted to the real hook, so production callers pass nothing and behave exactly as before.
   */
  useWidgetInstanceEditorHook?: typeof useWiredWidgetInstanceEditor | undefined;
  useWidgetInstanceEditorViewHook?: typeof useWidgetInstanceEditorView | undefined;
  useWidgetsOptionsHook?: typeof useWidgetsOptions | undefined;
}

export default function WidgetInstanceEditor({ widgetId, widgetType: queryWidgetType, useWidgetInstanceEditorHook = useWiredWidgetInstanceEditor, useWidgetInstanceEditorViewHook = useWidgetInstanceEditorView, useWidgetsOptionsHook = useWidgetsOptions }: WidgetInstanceEditorProps) {
  const { slots: { ConfigFields: WidgetConfigFields }, widgetTypes } = useWidgetsOptionsHook();
  const { blocks, isNew, widget, whereUsed, title, setTitle, config, setConfig, message, error,
    fieldErrors, saving, inTrash, save, t, gate, onBackClick, reload,
  } = useWidgetInstanceEditorViewHook({ widgetId, widgetType: queryWidgetType, useWidgetInstanceEditorHook, widgetTypes });

  if (gate.guard !== null) return <WidgetInstanceGuardNotice guard={gate.guard} t={t} onRetry={reload} />;
  // `widgetEditorGate`'s "no-type" case already covers a null `widgetType` above, but TS can't
  // see through that opaque function call; `widgetEditorGate` hands back the narrowed type so the
  // JSX below needs neither a `!` assertion nor a never-taken null check.
  const { widgetType } = gate;
  const block = widget && isReusableBlock(widget) ? blocks : undefined;

  return (
    <div className="page">
      <WidgetInstanceEditorHeader t={t} isNew={isNew} message={message} error={error} saving={saving} inTrash={inTrash} save={save} onBackClick={onBackClick} />

      {widget && <UsageNotice widget={widget} blocks={block} whereUsed={whereUsed} inTrash={inTrash} t={t} />}

      {/* Audit finding: placeholder-only, no `<label>` — same fix as `PostEditor.tsx`'s title field
          (see `styles/editor.css`'s `.a11y-label-wrap` comment). */}
      <label className="a11y-label-wrap">
        <span className="visually-hidden">{t("Widget title")}</span>
        <input
          className="editor-title"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder={t("Widget title")}
          {...agentHandle({ handle: "widget-instance-title" }, { role: "field", label: "This widget's title" })}
        />
      </label>
      <p className="muted-cell">{t("Type:")} {block ? t("Reusable block") : widgetTypeLabel({ widgetType, types: widgetTypes }, { t })}</p>

      <div className="widget-config-form">
        <WidgetConfigFields widgetType={widgetType} config={config} onChange={setConfig} agentHandle="widget-instance-config" t={t} />
        {fieldErrors.map((fe, i) => (
          <p key={i} className="save-error" role="alert">
            {fe.field}: {fe.reason}
          </p>
        ))}
      </div>
    </div>
  );
}

function UsageNotice({ widget, blocks, whereUsed, inTrash, t }: {
  widget: AdminWidget;
  blocks: AdminWidgetsPort | undefined;
  whereUsed: AdminWidgetWhereUsed;
  inTrash: boolean | undefined;
  t: WidgetsTranslate;
}) {
  if (!blocks) return <WhereUsedBanner whereUsed={whereUsed} t={t} />;
  return <div className="notice jini-widget-where-used-banner">
    <p>{t("Editing this block changes every page that uses it.")}</p>
    <BlockUses key={widget.id} api={blocks} id={widget.id} uses={whereUsed} disabled={inTrash} t={t} />
  </div>;
}
