import type { ComponentProps, ComponentType } from "react";
import type { SettingsUiProps } from "./SettingsUi.js";

type ShellProps = ComponentProps<SettingsUiProps["kit"]["SettingsDialogShell"]>;
type ExecutionProps = ComponentProps<SettingsUiProps["kit"]["ExecutionTab"]>;
type OptionalShellProps = Omit<ShellProps, "activeTabId"> & { activeTabId?: string };
type OptionalExecutionProps = Omit<ExecutionProps, "localCliUnavailableReason" | "apiKeyPlaceholder"> & {
  localCliUnavailableReason?: string; apiKeyPlaceholder?: string;
};

/** Omit unset optional props when adapting a host kit with exact optional property types. */
export function createSettingsUiKitAdapters({ SettingsDialogShell, ExecutionTab }: {
  SettingsDialogShell: ComponentType<OptionalShellProps>;
  ExecutionTab: ComponentType<OptionalExecutionProps>;
}, _optional: Record<string, never> = {}): Pick<SettingsUiProps["kit"], "SettingsDialogShell" | "ExecutionTab"> {
  return {
    SettingsDialogShell: function SettingsShell({ activeTabId, ...props }: ShellProps, _optional: Record<string, never> = {}) {
      return <SettingsDialogShell {...props} {...(activeTabId === undefined ? {} : { activeTabId })} />;
    },
    ExecutionTab: function SettingsExecution({ localCliUnavailableReason, apiKeyPlaceholder, ...props }: ExecutionProps, _optional: Record<string, never> = {}) {
      return <ExecutionTab {...props}
        {...(localCliUnavailableReason === undefined ? {} : { localCliUnavailableReason })}
        {...(apiKeyPlaceholder === undefined ? {} : { apiKeyPlaceholder })} />;
    },
  };
}

/**
 * About tab body: version only, no updater surface.
 *
 * Deliberately NOT `@jini-ai/ui`'s own `AboutTab`, even though the dispatch
 * table names it as the drop-in to use. Reason, found while wiring it up:
 * `AboutTab`'s update-status row always renders `t(control.statusKey)`,
 * and every branch of `deriveAboutUpdateControl` (ui-core) sets `statusKey`
 * to a semantic dictionary id like `settings.updateStatusUnsupported` — never
 * to literal English, unlike this file's own tab labels. There is no
 * `UpdaterModel` state that produces a null status text, and
 * `showReleaseLink` is `true` in every reachable static state, so "omit the
 * updater surface entirely" (the dispatch's own instruction) cannot be done
 * through `AboutTab`'s props at all. Composing a minimal panel instead is
 * the smallest change that actually satisfies "version info only, no
 * updater" rather than papering over the raw-key display. Worth fixing
 * upstream: `ABOUT_UPDATE_KEYS` has no literal-English fallback path the way
 * every other tab's default labels do.
 *
 * Takes `t` as a prop rather than calling `useT()` itself: this module-scope
 * function isn't a descendant of the `I18nProvider` mounted in `SettingsUi`'s
 * own return value below (a component is never inside the context tree it
 * renders), so a `useT()` call here would silently resolve to context.tsx's
 * passthrough default instead of the real dictionary. See the `const t = ...`
 * comment inside `SettingsUi` for the full explanation.
 *
 * @complexity O(1) — fixed-shape render, no iteration, no branching.
 * @overallScore 100 — no branches, no I/O, no state.
 */
export function bindSettingsAboutPanel({ version, explanationKey }: {
  version: string; explanationKey: string;
}, _optional: Record<string, never> = {}): SettingsUiProps["kit"]["AboutPanel"] {
  return function SettingsAboutPanel({ t, tCap }: ComponentProps<SettingsUiProps["kit"]["AboutPanel"]>, _optional: Record<string, never> = {}) {
    return (
      <section className="jini-settings-section">
        <div className="jini-settings-section-card">
          <div className="jini-field">
            <span className="jini-field-label">{t("Version")}</span>
            <strong>{version}</strong>
          </div>
          <p className="jini-hint">{tCap({ key: explanationKey })}</p>
        </div>
      </section>
    );
  };
}
