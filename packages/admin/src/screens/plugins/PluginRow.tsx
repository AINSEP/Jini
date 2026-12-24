import { agentHandle } from "@jini-ai/core/agent-handles";
import { useId, type ReactNode } from "react";

import type { AdminPluginDto } from "@jini-ai/core/contracts/site/cms-plugins";
import { PluginChevronIcon, PluginPackageIcon } from "./plugins-visuals.js";
import { EyeIcon } from "./agent-plugins-visuals.js";

import { usePluginRules } from "./rules-context.js";
import { usePluginRowFocus } from "./hooks/use-plugin-row-focus.hooks.js";

import { type Translate } from '@jini-ai/core/text';
/**
 * @file One host-format plugin package plugin, as a ROW — the shared shell both the Installed and Downloaded
 * tabs render through. Structurally mirrors `AgentPluginRow.tsx` (icon, name + version chip, a
 * one-line subline, an expander, then right-aligned controls), the sibling screen's own
 * plain-table-to-row redesign from the same night, but is not byte-for-byte identical and imports
 * nothing from that file: `AdminPluginDto` has no free-text description (its subline is
 * a summary of its source, access and health instead) and a host-format plugin package row exposes exactly
 * ONE tab-specific control at a time (after the eye button every row carries, 2026-09-13) — the
 * Enabled toggle on Installed, or Remove on Downloaded —
 * never both, since that split is what replaced the single unified table `Plugins.tsx` used to
 * render (see that file's own header for the tab-by-tab rationale).
 *
 * The action area itself is a caller-supplied slot (`action`) rather than a `tab` enum branching
 * inside this component: `Plugins.tsx` already knows which tab it is rendering and builds the
 * right control (a plain toggle button, or the Remove icon button) itself, so this file's only job
 * stays the row's shell — identity, expansion, and the quarantine/errors detail panel — the same
 * single-responsibility split `AgentPluginListPanel`'s own slot props establish for its sibling.
 *
 * Accessibility decisions carried over verbatim from `AgentPluginRow`'s own header (not
 * re-litigated here):
 *  - The expander is the row's own summary button (`aria-expanded`/`aria-controls`), not a separate
 *    chevron competing with the action control for a hit target.
 *  - The detail panel is ALWAYS rendered and hidden via the `hidden` attribute, so `aria-controls`
 *    always resolves; `styles.css` carries the matching `[hidden] { display: none; }` guard.
 *  - The summary's accessible name is the heading text alone (`aria-labelledby`), not the whole
 *    button's content — the row's built-in-plugin note or long error list must not become part of
 *    the expander's own announced name.
 */

interface PluginRowProps {
  /** The host's locale hook (the row labels its `source · tier · status` subline for that locale).
   * Retained for host bindings: the bound translator now supplies the localized copy. */
  readonly useAdminLocaleHook: () => string;
  hooks?: { usePluginRowFocus: typeof usePluginRowFocus };
  usePluginRulesHook?: typeof usePluginRules;
  readonly plugin: AdminPluginDto;
  readonly t: Translate;
  readonly expanded: boolean;
  readonly onToggleExpanded: () => void;
  readonly agentHandleBase: string;
  /** The tab-specific right-aligned control — the Enabled toggle button (Installed) or the Remove
   *  icon button (Downloaded). Rendered as-is; this component makes no decision about which one it
   *  is. */
  readonly action: ReactNode;
  /** Opens the read-only package-files viewer for this plugin (`PluginPackageFilesModal`). */
  readonly onInspect: () => void;
  /** Present only for a provider plugin that declares settings: opens its settings card. */
  readonly onSettings?: () => void;
  /** The row the page's `?plugin=` deep link names: scrolled to, focused and highlighted. */
  readonly focused?: boolean;
}

/** The facts every row has (`rules.ts`'s `pluginRowFacts`) — always rendered, so a healthy
 *  plugin's expander is never an empty box (mobile catalog PL-2, 2026-10-06). A labelled `group`,
 *  not a heading: the row's own summary button already names the plugin. */
function PluginRowFacts({ plugin, t, usePluginRulesHook = usePluginRules }: { plugin: AdminPluginDto; t: Translate; usePluginRulesHook?: typeof usePluginRules }) {
  const { pluginRowFacts } = usePluginRulesHook();
  return (
    <dl className="jini-plugin-row-facts" role="group" aria-label={t("Plugin details")}>
      {pluginRowFacts({ plugin, translate: t }).map((fact) => (
        <div key={fact.label} className="jini-plugin-row-fact">
          <dt>{fact.label}</dt>
          <dd>{fact.value}</dd>
        </div>
      ))}
    </dl>
  );
}

/** Quarantine, name conflicts (2026-10-04) + per-plugin `errors[]` — genuine operational signal,
 *  moved here from the pre-split table's own always-visible columns (`Plugins.tsx`'s prior
 *  `quarantine`/`errors` `DataTable` columns). Rendered only when the plugin actually has one of
 *  them, same "don't assert a question was asked and answered none" rule `AgentPluginRow`'s own
 *  `DetailChips` documents — that decision, and every string, comes from `rules.ts`'s
 *  `pluginRowDetailView`. */
function PluginRowProblems({ plugin, t, usePluginRulesHook = usePluginRules }: { plugin: AdminPluginDto; t: Translate; usePluginRulesHook?: typeof usePluginRules }) {
  const { pluginRowDetailView } = usePluginRulesHook();
  const view = pluginRowDetailView({ plugin, translate: t });
  if (!view) return null;
  return (
    <>
      {view.quarantine ? (
        <div className="jini-plugin-errors">
          <span className="save-error">{view.quarantine.headline}</span>
          <div>{view.quarantine.reason}</div>
        </div>
      ) : null}
      {view.startFailure ? (
        <div className="jini-plugin-errors">
          <span className="save-error">{view.startFailure.headline}</span>
          <div>{view.startFailure.reason}</div>
          {view.startFailure.code ? <div>{view.startFailure.code}</div> : null}
        </div>
      ) : null}
      {view.conflicts ? (
        <div className="jini-plugin-errors">
          <span className="save-error">{view.conflicts.heading}</span>
          <ul>
            {view.conflicts.lines.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </div>
      ) : null}
      {view.errors.length > 0 ? (
        <ul className="jini-plugin-errors">
          {view.errors.map((e) => (
            <li key={`${e.code}:${e.file ?? ""}:${e.message}`}>
              <span className="save-error">{e.code}</span> <span>{e.message}</span>
            </li>
          ))}
        </ul>
      ) : null}
    </>
  );
}

export function PluginRow({ plugin, t, expanded, onToggleExpanded, agentHandleBase, action, onInspect, onSettings, focused = false, hooks = { usePluginRowFocus }, usePluginRulesHook = usePluginRules }: PluginRowProps) {
  const { pluginSubline } = usePluginRulesHook();
  const detailId = useId();
  const headingId = useId();
  const rowRef = hooks.usePluginRowFocus({ focused, summarySelector: ".jini-plugin-row-summary" });

  return (
    <li ref={rowRef} className="jini-plugin-row" data-enabled={plugin.enabled} data-focused={focused || undefined} aria-label={plugin.name}>
      <div className="jini-plugin-row-main">
        <button
          type="button"
          className="jini-plugin-row-summary"
          aria-expanded={expanded}
          aria-controls={detailId}
          aria-labelledby={headingId}
          onClick={onToggleExpanded}
          {...agentHandle({ handle: `${agentHandleBase}-details` }, { role: "button", label: `Show or hide the "${plugin.name}" plugin's details` })}
        >
          <span className="jini-plugin-row-glyph">
            <PluginPackageIcon size={18} />
          </span>
          <span className="jini-plugin-row-text">
            <span className="jini-plugin-row-heading" id={headingId}>
              <span className="jini-plugin-row-name">{plugin.name}</span>
              {/* The explicit `{" "}` is load-bearing, not formatting — same reasoning
                  `AgentPluginRow`'s own identical comment gives: this heading IS the summary
                  button's accessible name, and accessible-name computation concatenates adjacent
                  inline elements with no separator, which the flex `gap` cannot supply. */}
              {" "}
              <span className="jini-plugin-row-version">v{plugin.version}</span>
            </span>
            <span className="jini-plugin-row-subline">{pluginSubline(plugin, { translate: t })}</span>
          </span>
          <span className="jini-plugin-row-chevron">
            <PluginChevronIcon />
          </span>
        </button>
        <div className="jini-plugin-row-actions">
          {onSettings ? (
            <button
              type="button"
              className="jini-plugin-settings-btn"
              onClick={onSettings}
              aria-label={`${t("Settings")} — ${plugin.name}`}
              {...agentHandle({ handle: `${agentHandleBase}-settings` }, { role: "button", label: `Open the "${plugin.name}" settings` })}
            >
              {t("Settings")}
            </button>
          ) : null}
          <button
            type="button"
            className="jini-plugin-icon-btn"
            onClick={onInspect}
            // Same accessible name as `AgentPluginRow`'s eye button: the label reads identically on
            // every row, so the plugin's own name has to be part of it.
            aria-label={`${t("Inspect package files")} — ${plugin.name}`}
            {...agentHandle({ handle: `${agentHandleBase}-inspect` }, { role: "button", label: `Inspect the "${plugin.name}" package files` })}
          >
            <EyeIcon />
          </button>
          {action}
        </div>
      </div>
      <div className="jini-plugin-row-detail" id={detailId} hidden={!expanded}>
        <PluginRowFacts plugin={plugin} t={t} />
        <PluginRowProblems plugin={plugin} t={t} />
      </div>
    </li>
  );
}
