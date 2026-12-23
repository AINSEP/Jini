import { LoadFailure } from '../../../react/components/LoadFailure.js';
import type { ReactNode } from "react";
import { useSeoTabs } from "../hooks/SeoPage.hooks.js";
import type { SeoTabController } from "../hooks/SeoPage.hooks.js";
import type { SeoTabId } from "../../rules.js";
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

/** Page title block and the host's header slot. */
function SeoPageHeader({ locale, headerActions, t }: { locale: string; headerActions: ReactNode; t: SeoCopy }) {
  return (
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
  );
}

/** Load/save/regenerate outcomes of the whole screen. */
function SeoBanners({ error, notice }: { error: string | null; notice: string | null }) {
  // Both banners stay on the SHELL, above the tab strip, not inside a panel: `error` and
  // `notice` come from `useWiredSeo()` and describe the screen's own load/save/regenerate
  // outcomes, which are not owned by whichever tab happens to be open. A save confirmation
  // rendered inside the Site defaults panel would also be the one thing on the screen that
  // silently disappears when the operator switches tabs.
  return (
    <>
          {error ? <div className="jini-notice jini-notice-error">{error}</div> : null}
    {notice ? <div className="jini-notice">{notice}</div> : null}
    </>
  );
}

/** The sitemap modal, mounted only while the shell says it is open. */
function SeoSitemapModalSlot({ open, locale, sitemapEnabled, saving, regenerateSitemap, closeSitemapModal }: {
  open: boolean; locale: string; sitemapEnabled: boolean; saving: boolean; regenerateSitemap: () => Promise<boolean>; closeSitemapModal: () => void;
}) {
  // The sitemap modal stays on the shell rather than inside `SeoSitemapTab`: it is a portal-
  // shaped overlay over the whole page, and `sitemapModalOpen`/`closeSitemapModal` are shell
  // state from `useWiredSeo()`. Unchanged from before the tab conversion.
  return (
    <>
          {open ? (
      <SitemapModal
        locale={locale}
        sitemapEnabled={sitemapEnabled}
        regenerating={saving}
        onRegenerate={regenerateSitemap}
        onClose={closeSitemapModal}
      />
    ) : null}
    </>
  );
}

export function Seo({
  tabId, onTabChange, useSeoHook = useWiredSeo, useSeoCopyHook = useSeoCopy, useSeoOptionsHook = useSeoOptions,
  useSeoPageActionsHook = useSeoPageActions, useSeoTabsHook = useSeoTabs,
}: SeoProps = {}) {
  const t = useSeoCopyHook();
  const { headerActions } = useSeoOptionsHook();
  const { changeTab } = useSeoPageActionsHook({ onTabChange });
  const {
    settings,
    error,
    saving,
    notice,
    save,
    defaultOgImage,
    setDefaultOgImage,
    regenerateSitemap,
    sitemapModalOpen,
    openSitemapModal,
    closeSitemapModal,
    locale,
    reload,
  } = useSeoHook();

  // Locale is a context-backed hook; it must run on the loading/error renders too.
  const { activeTabId, tabs } = useSeoTabsHook({ tabId });
  if (error && !settings) return <div className="jini-page"><LoadFailure message={t({ locale: locale, key: "Could not load SEO settings." })} detail={error} onRetry={reload} t={key => t({ locale: locale, key })} className="jini-notice jini-notice-error" /></div>;
  if (!settings) return <div className="jini-page"><div className="jini-notice">{t({ locale: locale, key: "Loading SEO settings…" })}</div></div>;

  const controller: SeoTabController = {
    locale,
    settings,
    saving,
    save,
    defaultOgImage,
    setDefaultOgImage,
    regenerateSitemap,
    openSitemapModal,
  };

  return (
    <div className="jini-page jini-seo-page">
      <SeoPageHeader locale={locale} headerActions={headerActions} t={t} />
      <SeoBanners error={error} notice={notice} />

      <TabBar
        ariaLabel="SEO"
        tabs={tabs}
        activeId={activeTabId}
        onChange={changeTab}
        containerHandle="seo-tab-bar"
      />
      {seoTabPanel({ activeTabId, controller })}

      <SeoSitemapModalSlot open={sitemapModalOpen} locale={locale} sitemapEnabled={settings.sitemapEnabled} saving={saving} regenerateSitemap={regenerateSitemap} closeSitemapModal={closeSitemapModal} />
    </div>
  );
}

/** Panel selection is presentation dispatch; this never changes the defaults form's field set. */
function seoTabPanel(
  { activeTabId, controller }: { activeTabId: SeoTabId; controller: SeoTabController },
  _optional: Record<string, never> = {},
) {
  if (activeTabId === 'sitemap') return <SeoSitemapTab controller={controller} />;
  if (activeTabId === 'entries') return <SeoEntrySection locale={controller.locale} />;
  return <SeoDefaultsTab controller={controller} />;
}

export { Seo as SeoPage };
