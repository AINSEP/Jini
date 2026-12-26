import type { ChangeEvent, ComponentType } from "react";
import { agentHandle } from "@jini-ai/core/agent-handles";
import type { Translate } from "@jini-ai/core/text";
import { bindStaticExport, type StaticExportController } from "./hooks/use-static-export.hooks.js";
import { bindStaticPublish, type StaticPublishController } from "./hooks/use-static-publish.hooks.js";
import { bindPublishCredentials, type PublishCredentialRowState, type PublishCredentialsController } from "./hooks/use-publish-credentials.hooks.js";
import { credentialFieldHandleId } from "./rules.js";
import type { DeploymentCapability } from "./rules.js";
import { CapabilityList, StaticSiteIcon, StepDoneIcon } from "./deployment-visuals.js";
import { BuildExportCard } from "./StaticExportCard.js";
import { PublishCredentialsSection } from "./StaticPublishCredentials.js";
import { StaticPublishForm } from "./StaticPublishForm.js";

/**
 * Static Site has three cards: build an export, connect the selected provider, and publish.
 * Host-injected hooks supply export, publish and credential actions. Only the selected provider's
 * credential row is shown; connected indicators across providers also carry accessible labels.
 */

export interface StaticSiteTabProps {
  /** DI seams for tests — same convention as every other wired-hook prop in this app
   *  (`DockerfileTabProps.useDockerfileSourceHook`, `OverviewTabProps.useDeploymentOverviewHook`). */
  hooks: {
    useStaticExportHook: () => StaticExportController;
    useStaticPublishHook: () => StaticPublishController;
    usePublishCredentialsHook: (required: { targets: StaticPublishController["targets"] }) => PublishCredentialsController;
    useAdminLocale: () => string;
    useWiredCopyToClipboard: () => { copied: boolean; copy: (text: string) => Promise<boolean> };
  };
  kit: {
    Icon: Parameters<typeof StepDoneIcon>[0]["Icon"];
    CredentialHint: ComponentType<{ hint?: NonNullable<PublishCredentialRowState["saved"]>["tokenHint"] | null }>;
    SecretInput: ComponentType<{ label: string; secret: boolean; id: string; autoComplete: "new-password"; value: string; disabled?: boolean; onChange: (event: ChangeEvent<HTMLInputElement>) => void }>;
    TabBar: ComponentType<{ ariaLabel: string; tabs: readonly { id: string; label: string; dot: boolean; dotLabel: string }[]; activeId: string; onChange: (id: string) => void }>;
    ErrorNotice: ComponentType<{ failure: NonNullable<StaticPublishController["publishFailure"]>; t: Translate; className: string }>;
  };
  deps: {
    PUBLISH_RUN_RESULT_CLASSES: { readonly success: string; readonly error: string };
    LINE_ICON: Parameters<typeof StepDoneIcon>[0]["lineIcon"];
    copy: {
      credentialSubtitle: string;
      exportDescription: string;
      exportCommand: string;
      storedTokenNotice: string;
      pickerTokenNotice: string;
      productName: string;
    };
    asciiSlug: Parameters<typeof credentialFieldHandleId>[0]["asciiSlug"];
    STATIC_SITE_CAPABILITIES: readonly DeploymentCapability[];
    createStaticSiteTabTranslator: (required: { locale: string }) => Translate;
    adminHref: (required: { routePath: string }) => string;
    navigate: (required: { routePath: string }) => void;
    t: (required: { locale: string; key: string }) => string;
    VIEWER_TIME_ZONE: string;
    pluginsPath: string;
    accessTokensPath: string;
  };
}

export function StaticSiteTab(props: StaticSiteTabProps, _optional = {}) {
  const { deps, kit } = props;
  const { createStaticSiteTabTranslator } = deps;
  const { hooks } = props;
  const locale = hooks.useAdminLocale();
  const translate = createStaticSiteTabTranslator({ locale });

  const exportController = hooks.useStaticExportHook();
  const publishController = hooks.useStaticPublishHook();
  const credentialsController = hooks.usePublishCredentialsHook({ targets: publishController.targets });

  return (
    <div className="deployment-tab">
      <StaticExportCapabilities deps={deps} locale={locale} translate={translate} publishController={publishController} />

      <BuildExportCard deps={deps} hooks={hooks} controller={exportController} t={exportController.t} />

      <GettingItOnlineCard deps={deps} kit={kit}
        publishController={publishController}
        credentialsController={credentialsController}
        t={publishController.t}
      />
    </div>
  );
}

function StaticExportCapabilities({ locale, translate, publishController , deps }: { locale: string; translate: Translate; publishController: StaticPublishController } & Pick<StaticSiteTabProps, "deps">, _optional = {}) {
  const { LINE_ICON, t } = deps;
  return (
      <div className="card">
        <div className="card-head">
          <div className="deployment-path-head">
            <span className="deployment-path-icon">
              <StaticSiteIcon lineIcon={LINE_ICON} />
            </span>
            <h2 className="card-title">{t({ locale: locale, key: "What a static export gives you" })}</h2>
          </div>
          <div className="card-head-actions">
            <span className="status status-neutral">{t({ locale: locale, key: "Available here" })}</span>
          </div>
        </div>
        <div className="deployment-card-body">
          <p className="card-lead">
            {t({ locale: locale, key: "A fast, read-only copy of this site's published pages — no server behind it." })}
          </p>
          <StaticExportCapabilityDetails deps={deps} locale={locale} translate={translate} publishController={publishController} />
        </div>
      </div>
  );
}

function StaticExportCapabilityDetails({ locale, translate, publishController , deps }: { locale: string; translate: Translate; publishController: StaticPublishController } & Pick<StaticSiteTabProps, "deps">, _optional = {}) {
  const { LINE_ICON, STATIC_SITE_CAPABILITIES, t } = deps;
  return (
          <div className="deployment-split">
            <div>
              <span className="deployment-fact-label">{t({ locale: locale, key: "What survives the export" })}</span>
              <CapabilityList lineIcon={LINE_ICON} rows={STATIC_SITE_CAPABILITIES} t={translate} />
            </div>
            <div>
              <span className="deployment-fact-label">{t({ locale: locale, key: "Where it runs" })}</span>
              <ul className="deployment-chips">
                {(publishController.targets ?? []).map((target) => (
                  <li key={target.id} translate="no">
                    {target.label}
                  </li>
                ))}
              </ul>
              <p className="deployment-action-reason">
                {t({ locale: locale, key: "The output is a plain folder of files — any static host will serve it." })}
              </p>
            </div>
          </div>
  );
}

/** The "Getting it online" card — a provider picker and that provider's own credential step and
 *  preview+publish mini-form. Composed as its own function (not inline in `StaticSiteTab`) for the
 *  same complexity-gate reason `Deployment.tsx`'s `deploymentTabPanel` documents.
 *
 *  `t` is `publishController.t` (the injected hook's own bound translator), not a second one built
 *  from `useAdminLocale()` — same "the DI seam has to actually be exercised" reasoning
 *  `use-deployment-overview.unit.test.tsx`'s own "proving the value isn't built internally" test
 *  pins for `OverviewTab`. One card, one translator, so a test injecting a fake `useStaticPublishHook` controls every string
 *  this card renders. */
function GettingItOnlineCard({
  publishController,
  credentialsController,
  t: translate,
 deps, kit }: {
  publishController: StaticPublishController;
  credentialsController: PublishCredentialsController;
  t: Translate;
} & Pick<StaticSiteTabProps, "deps" | "kit">, _optional = {}) {
  const { adminHref, pluginsPath } = deps;
  if (publishController.targets?.length === 0 && !publishController.targetsError) {
    return <div className="empty-state">
      <p>{translate("Enable a hosting plugin to publish this site.")}</p>
      <a href={adminHref({ routePath: pluginsPath })}>{translate("Plugins")}</a>
    </div>;
  }
  // One `Set` lookup per render, not a `.find()` inside the `.map()` below — keeps the connected
  // check a single small expression the `tabs` map stays readable with. `undefined` (rows not
  // loaded yet) reads as "nothing connected yet" rather than a loading state of its own.
  const connectedProviderIds = new Set((credentialsController.rows ?? []).filter((row) => row.saved !== undefined).map((row) => row.providerId));

  return (
    <div
      className="card"
      {...agentHandle({ handle: "deployment-static-site-online-card" }, {
        role: "region",
        label: "Publish target picker and direct preview/publish form for this static export",
      })}
    >
      <div className="card-head">
        <h2 className="card-title">{translate("Getting it online")}</h2>
      </div>
      <GettingItOnlineContent kit={kit} deps={deps} publishController={publishController} credentialsController={credentialsController} connectedProviderIds={connectedProviderIds} t={translate} />
    </div>
  );
}

function GettingItOnlineContent({ publishController, credentialsController, connectedProviderIds, t: translate , kit, deps }: { publishController: StaticPublishController; credentialsController: PublishCredentialsController; connectedProviderIds: ReadonlySet<string>; t: Translate } & Pick<StaticSiteTabProps, "kit" | "deps">, _optional = {}) {
  const { TabBar } = kit;
  const selectedTargetId = publishController.target;
  return (
      <div className="deployment-card-body">
        <PublishTargetLoadNotice publishController={publishController} />
        {publishController.targetsError ? (
          <p className="notice error" role="status">
            {publishController.targetsError}
          </p>
        ) : null}
        <p className="card-lead">
          {translate(
            "The export is just a folder of files. Pick where it goes, then publish straight from here."
          )}
        </p>

        <TabBar
          ariaLabel={translate("Publish target")}
          tabs={(publishController.targets ?? []).map((target) => ({
            id: target.id,
            label: target.label,
            dot: connectedProviderIds.has(target.id),
            dotLabel: translate("Connected"),
          }))}
          activeId={selectedTargetId}
          onChange={publishController.setTarget}
        />

        <PublishCredentialsSection deps={deps} kit={kit} controller={credentialsController} selectedProviderId={selectedTargetId} t={translate} />
        <ManageAccessTokensLink deps={deps} t={translate} />

        <StaticPublishForm deps={deps} kit={kit}
          controller={publishController}
          credentialChangePending={credentialsController.credentialChangePending}
          chosenCredentialId={chosenCredentialIdForTarget(credentialsController, selectedTargetId)}
          t={translate}
        />
      </div>
  );
}

function PublishTargetLoadNotice({ publishController }: { publishController: StaticPublishController }, _optional = {}) {
  return publishController.loadError ? (
    <p
      className="notice error"
      role="status"
      {...agentHandle({ handle: "deployment-static-site-publish-load-error" }, {
        role: "status",
        label: "Shows the error when this publish's current status could not be loaded",
      })}
    >
      {publishController.loadError}
    </p>
  ) : null;
}

/**
 * Cross-link from this tab's single-token-per-provider credential row to the fuller Access Tokens
 * tab on the Security page — the owner's own ask, verbatim: "a button 'create access token' that
 * takes them back to the access token tab on the security page." This tab's own row above still
 * handles the common case inline (one token per provider, paste-and-save) — {@link
 * PublishCredentialsSection} is deliberately UNCHANGED by this link, per the standing "Static Site
 * stays as-is for now" decision (`ADS-memory/reports/2026-08-17-source-control-ui.md`). This is the
 * escape hatch to what Security's Access Tokens tab can do that this row cannot: save a SECOND named
 * token for the same provider, rename one, or remove one — `AccessTokensTab.tsx`'s own header on
 * why "Create" living there too is not a duplicate of what this tab does.
 *
 * One link per card, not one per provider — clicking it always lands on the same destination
 * regardless of which of the four tabs is currently selected, so it renders once beneath the
 * credential section rather than being threaded through {@link PublishCredentialFields} four times.
 * Plain `navigate()`, not `{ replace: true }` — this is a real navigation to a different page (the
 * reader may want the Back button to return here), unlike this tab's own `handleTabChange`-style
 * calls, which only swap a `?tab=` query param on the SAME page.
 * @complexity O(1) — no branches.
 */
function ManageAccessTokensLink({ t: translate , deps }: { t: Translate } & Pick<StaticSiteTabProps, "deps">, _optional = {}) {
  const { navigate, accessTokensPath } = deps;
  return (
    <p className="deployment-action-reason">
      {translate("Need to save more than one token, rename one, or manage every saved credential in one place?")}{" "}
      <button
        type="button"
        className="link-button"
        onClick={() => navigate({ routePath: accessTokensPath })}
        {...agentHandle({ handle: "deployment-static-site-manage-tokens-link" }, {
          role: "button",
          label: "Go to the Access Tokens tab on the Security page to create, rename, or manage saved tokens",
        })}
      >
        {translate("Create access token")}
      </button>
    </p>
  );
}

/** The token-based preview+publish mini-form for whichever target is currently selected. Reads
 *  ONLY the fields the current target uses (see `use-static-publish.hooks.ts`'s header for why the
 *  hook still keeps all five target fields in state at once) — a target never shows another
 *  target's companion field (e.g. an owner/repo pair vs a `teamId`); a target with neither shows neither. */
/** The saved connection this provider's row is currently showing as the one that publishes — the
 *  id the Publish request must NAME, so the server publishes with that account instead of resolving
 *  whichever row is default when the POST lands (terra review 2026-09-20, finding 1). `undefined`
 *  when this provider has no saved connection: an install publishing from server env vars has no
 *  connection ids at all, and that caller keeps the server's default lookup.
 *
 *  Reads `saved` and not `selectingCredentialId`: a pick still in flight is not yet the connection
 *  that publishes, and Publish is disabled for that whole window anyway
 *  ({@link PublishCredentialsController.credentialChangePending}).
 *
 *  @complexity O(providers) — a four-element scan. */
function chosenCredentialIdForTarget(controller: PublishCredentialsController, target: string): string | undefined {
  return controller.rows?.find((row) => row.providerId === target)?.saved?.id;
}

export function bindStaticSiteTab(required: StaticSiteTabProps, _optional = {}) {
  return function BoundStaticSiteTab(_required: Record<string, never>, _optional = {}) {
    return <StaticSiteTab {...required} />;
  };
}

export interface StaticSiteTabBinding {
  staticExport: Parameters<typeof bindStaticExport>[0];
  staticPublish: Parameters<typeof bindStaticPublish>[0];
  publishCredentials: Parameters<typeof bindPublishCredentials>[0];
  hooks: Pick<StaticSiteTabProps["hooks"], "useAdminLocale" | "useWiredCopyToClipboard">;
  kit: StaticSiteTabProps["kit"];
  deps: StaticSiteTabProps["deps"];
}

/** Compose the export, publish and credential controllers once, outside render. Hosts supply
 * every hook, port, translator, timer, visual and product policy; no browser or provider is chosen
 * here. Keep the injected hook props so tests and other hosts can replace each controller. */
export function createStaticSiteTabProps(required: StaticSiteTabBinding, _optional = {}): StaticSiteTabProps {
  const useStaticExport = bindStaticExport(required.staticExport);
  const useStaticPublish = bindStaticPublish(required.staticPublish);
  const usePublishCredentials = bindPublishCredentials(required.publishCredentials);
  return {
    kit: required.kit,
    deps: required.deps,
    hooks: {
      ...required.hooks,
      useStaticExportHook: () => useStaticExport({}),
      useStaticPublishHook: () => useStaticPublish({}),
      usePublishCredentialsHook: usePublishCredentials,
    },
  };
}
