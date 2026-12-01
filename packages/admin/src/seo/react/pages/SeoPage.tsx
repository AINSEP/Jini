import type { ReactNode } from "react";
import { useSeoTabs } from "../hooks/SeoPage.hooks.js";
import type { SeoTabController } from "../hooks/SeoPage.hooks.js";
import type { SeoCopy } from "../components/SeoEntryFields.js";


import { TabBar } from "../../../react/kit.js";
import { useSeoCopy, useSeoOptions } from "../hooks/SeoPorts.hooks.js";
import { useWiredSeo } from "../hooks/use-seo.hooks.js";
import { useSeoPageActions } from "../hooks/SeoPage.hooks.js";
import { SitemapModal } from "../components/SitemapModal.js";

import { SeoEntrySection } from "../components/SeoEntryPanel.js";
import { SeoSitemapTab } from "../tabs/SeoSitemapTab.js";
import { SeoDefaultsTab } from "../tabs/SeoDefaultsTab.js";








/** Site defaults, sitemap operations and entry SEO share one shell. Outcomes and the sitemap
 * modal stay outside the active tab. The defaults tab keeps all seven fields in one form;
 * copy, header actions and media selection remain injected. See SOURCE-RATIONALE.md for history. */
export interface SeoProps {
  /** The `?tab=` query value from `panels.tsx`'s `seo` route (`URLSearchParams.get` returns `null`
   *  when the param is absent). Guarded by `resolveSeoTabId`, so a stale link or a typo opens Site
   *  defaults rather than a blank panel. */
  tabId?: string | null | undefined;
  /** Dependency injection seam for tests — the same convention `@jini-ai/ui`'s `CustomSelect` uses
   *  for `useCustomSelect`. Defaulted to the real hook, so production callers (`panels.tsx`) pass
   *  nothing and behave exactly as before. */
  useSeoHook?: typeof useWiredSeo;
  useSeoCopyHook?: typeof useSeoCopy;
  useSeoOptionsHook?: typeof useSeoOptions;
  useSeoPageActionsHook?: typeof useSeoPageActions;
  useSeoTabsHook?: typeof useSeoTabs;
  onTabChange?: ((required: { tab: string }, optional?: Record<string, never>) => void) | undefined;
}

export function Seo({
  tabId, onTabChange, useSeoHook = useWiredSeo, useSeoCopyHook = useSeoCopy, useSeoOptionsHook = useSeoOptions,
  useSeoPageActionsHook = useSeoPageActions, useSeoTabsHook = useSeoTabs,
}: SeoProps = {}) {
  const t = useSeoCopyHook();
  const { headerActions } = useSeoOptionsHook();
  const { changeTab } = useSeoPageActionsHook({ onTabChange });
  const controller = useSeoHook();
  const { settings, error, locale } = controller;

  // Locale is a context-backed hook; it must run on the loading/error renders too.
  const tabs = useSeoTabsHook({ tabId });
  if (error && !settings) return <div className="jini-page"><div className="jini-notice jini-notice-error">{error}</div></div>;
  if (!settings) return <div className="jini-page"><div className="jini-notice">{t({ locale: locale, key: "Loading SEO settings…" })}</div></div>;

  return <SeoContent controller={{ ...controller, settings }} headerActions={headerActions} t={t} {...tabs} changeTab={changeTab} />;
}

/** Loaded content keeps outcomes and the conditional sitemap modal outside the active panel.
 * The same narrowed-controller spread is used by the standalone module tabs. */
function SeoContent({ controller, headerActions, t, activeTabId, tabs, changeTab }: {
  controller: ReturnType<typeof useWiredSeo> & Pick<SeoTabController, "settings">;
  headerActions: ReactNode; t: SeoCopy;
} & ReturnType<typeof useSeoTabs> & ReturnType<typeof useSeoPageActions>) {
  const { locale, settings, error, notice, saving, regenerateSitemap, sitemapModalOpen, closeSitemapModal } = controller;
  return (
    <div className="jini-page jini-seo-page">
      <div className="jini-page-header">
        <div className="jini-page-header-text">
          <p className="jini-page-kicker">{t({ locale: locale, key: "Marketing" })}</p>
          <h1 className="jini-page-title">SEO</h1>
          <p className="jini-page-description">
            {t({ locale: locale, key: "Site-wide defaults for meta titles, descriptions, social previews, and robots directives." })}
          </p>
        </div>
        <div className="jini-page-actions">
          {headerActions}
        </div>
      </div>
      {error ? <div className="jini-notice jini-notice-error">{error}</div> : null}
      {notice ? <div className="jini-notice">{notice}</div> : null}

      <TabBar
        ariaLabel="SEO"
        tabs={tabs}
        activeId={activeTabId}
        onChange={changeTab}
        containerHandle="seo-tab-bar"
      />
      {activeTabId === 'sitemap' ? <SeoSitemapTab controller={controller} />
        : activeTabId === 'entries' ? <SeoEntrySection locale={locale} />
          : <SeoDefaultsTab controller={controller} />}

      {sitemapModalOpen ? (
        <SitemapModal locale={locale} sitemapEnabled={settings.sitemapEnabled} regenerating={saving}
          onRegenerate={regenerateSitemap} onClose={closeSitemapModal} />
      ) : null}
    </div>
  );
}

export { Seo as SeoPage };
