import { LoadFailure } from "../../react/components/LoadFailure.js";
import { useState, type JSX, type ReactNode } from "react";
import { ConfirmDialog } from "../../react/components/ConfirmDialog/ConfirmDialog.js";
import { agentHandle } from "@jini-ai/core/agent-handles";
import type { TaxonomyController } from "./hooks/use-taxonomy.hooks.js";
import type { TaxonomyScreenHooks, TaxonomyScreenParts, Translate } from "./taxonomy-screen-parts.js";
import { namespaceList } from "./TaxonomyTermList.js";
import { TermDetailPanel } from "./TermDetailPanel.js";

/**
 * @file Categories & Tags markup. The host supplies the state hooks, status label and publish button.
 * Merge uses separate plan, confirm and execute stages; blocked deletes show a scoped remedy.
 * Reparent, deprecate and slug controls are omitted because their contracts are not available.
 */

export interface TaxonomyProps extends TaxonomyScreenParts {
  /** The screen's top-level state hook — the host's bound `useTaxonomy` (or a test double). */
  useTaxonomyHook: () => TaxonomyController;
  /** The host's "publish this section" control, placed first in the page header's actions. */
  publishButton: ReactNode;
}

interface NewTaxonomyFormProps {
  onCreated: () => void;
  /** Translator closure — see `Taxonomy()`'s own `t`. */
  t: Translate;
  useNewTaxonomyFormHook: TaxonomyScreenHooks["useNewTaxonomyFormHook"];
}

/** New-taxonomy form (REQ-02) — name + hierarchical toggle, calling `api.createTaxonomy`. Mirrors
 * `NewTermForm`'s local-state/submit/error shape. */
function NewTaxonomyForm(props: NewTaxonomyFormProps): JSX.Element {
  const { onCreated, t } = props;
  const { name, setName, hierarchical, setHierarchical, error, saving, submit } = props.useNewTaxonomyFormHook({ onCreated });

  return (
    <form className="jini-notice jini-taxonomy-new-term-form" onSubmit={submit}>
      <label htmlFor="new-taxonomy-name">{t("New taxonomy")}</label>
      <span className="jini-editor-actions">
        <input
          id="new-taxonomy-name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder={t("e.g. Category")}
          {...agentHandle({ handle: "taxonomy-new-name" }, { role: "field", label: "The new taxonomy's name" })}
        />
        <label>
          <input
            type="checkbox"
            checked={hierarchical}
            onChange={(e) => setHierarchical(e.target.checked)}
            {...agentHandle({ handle: "taxonomy-new-hierarchical" }, {
              role: "checkbox",
              label: "Whether this taxonomy's terms can be nested under a parent term",
            })}
          />
          {t("Hierarchical")}
        </label>
        {/* The one page-level primary — the entry point for the whole feature. Everything below
            (per-group "Add term", the merge wizard's "Plan"/"Confirm") is scoped and repeated
            rather than a single headline action, so those stay secondary; see their own comments. */}
        <button
          type="submit"
          disabled={saving}
          {...agentHandle({ handle: "taxonomy-new-submit" }, { role: "button", label: "Create this taxonomy" })}
        >
          {saving ? t("Saving…") : t("Create taxonomy")}
        </button>
      </span>
      {error ? (
        <span className="jini-save-error" role="alert">
          {error}
        </span>
      ) : null}
    </form>
  );
}

type TaxonomyPageHeaderProps = Pick<TaxonomyController, "formOpen" | "setFormOpen" | "t">
  & Pick<TaxonomyProps, "publishButton">;

/** The page title plus the "New taxonomy"/"Cancel" toggle button — extracted from `Taxonomy`
 *  verbatim, same reason `Users.tsx`'s `UsersPageHeader` split off its own `formOpen` ternaries:
 *  `Taxonomy` was still 13/10 (cyclomatic over the ceiling) with them inline. */
function TaxonomyPageHeader({ formOpen, setFormOpen, publishButton, t }: TaxonomyPageHeaderProps): JSX.Element {
  return (
    <div
      className="jini-page-header"
      {...agentHandle({ handle: "taxonomy-header" }, {
        role: "region",
        label: "Categories & Tags header — page title and the New taxonomy button",
      })}
    >
      <div className="jini-page-header-text">
        <p className="jini-page-kicker">{t("Content")}</p>
        <h1 className="jini-page-title">{t("Categories & Tags")}</h1>
        <p className="jini-page-description">
          {t("Organize content with taxonomies and terms — categories, tags, and any custom hierarchy you define.")}
        </p>
      </div>
      {/* Same `formOpen` toggle idiom as `Integrations.tsx`'s "Add webhook" button — see
          `useTaxonomy`'s own comment for why this replaced the old always-open form. */}
      <div className="jini-page-actions">
        {publishButton}
        <button
          className={formOpen ? "jini-btn-secondary" : undefined}
          onClick={() => setFormOpen((v) => !v)}
          {...agentHandle({ handle: "taxonomy-new-toggle" }, {
            role: "button",
            label: "Open or close the new-taxonomy form",
          })}
        >
          {formOpen ? t("Cancel") : t("New taxonomy")}
        </button>
      </div>
    </div>
  );
}

interface TrashDialogProps {
  target: { name: string } | null;
  bodyKey: string;
  handle: string;
  pending: boolean;
  onConfirm: () => Promise<void>;
  onCancel: () => void;
  t: Translate;
}

/** Share the destructive controls while keeping each target's warning and action separate. */
function TrashDialog({ target, bodyKey, handle, pending, onConfirm, onCancel, t }: TrashDialogProps): JSX.Element {
  return (
    <ConfirmDialog
      open={target !== null}
      agentHandle={handle}
      title={t("Move to trash?")}
      body={target ? <p>{t(bodyKey).replace("{name}", () => target.name)}</p> : null}
      confirmLabel={t("Move to trash")}
      destructive
      pending={pending}
      onConfirm={onConfirm}
      onCancel={onCancel}
    />
  );
}

type TaxonomyNoticesProps = Pick<TaxonomyController, "copyFeedback" | "error" | "t"> & {
  /** No taxonomy exists yet — show the shared empty card. */
  empty: boolean;
};

/** The copy-feedback status line, the error banner and the empty card, in that order — extracted
 *  from `Taxonomy` verbatim (it was 11/10 cyclomatic with them inline). */
function TaxonomyNotices({ copyFeedback, error, empty, t }: TaxonomyNoticesProps): JSX.Element {
  return (
    <>
      {copyFeedback ? <p role="status">{copyFeedback}</p> : null}
      {error ? <div className="jini-notice jini-notice-error">{error}</div> : null}

      {empty ? (
        <div className="jini-card">
          <div className="jini-empty-state" role="status">{t("No taxonomies yet")}</div>
        </div>
      ) : null}
    </>
  );
}

/**
 * The Categories & Tags screen. Every hook is required: the host binds each to its live port,
 * locale and kit, and passes its status label and publish button.
 * @example <Taxonomy useTaxonomyHook={useWiredTaxonomy} useNewTermFormHook={useWiredNewTermForm} … StatusLabel={ServerLabel} publishButton={<PublishButton />} />
 */
export function Taxonomy(props: TaxonomyProps): JSX.Element {
  const { publishButton, ...parts } = props;
  // Place popups outside the row scroller but inside the bridge's page scope.
  // A callback ref supplies the mounted container before any menu can open.
  const [menuPortalContainer, setMenuPortalContainer] = useState<HTMLDivElement | null>(null);
  const controller = props.useTaxonomyHook();
  const { copyFeedback, taxonomies, error, selectedTermId, setSelectedTermId, selected, load, formOpen, setFormOpen, t } = controller;
  const deleteState = {
    copyHtmlEmbed: controller.copyHtmlEmbed,
    requestDeleteTerm: controller.requestDeleteTerm,
    deleteTermBlocked: controller.deleteTermBlocked,
    requestDeleteTaxonomy: controller.requestDeleteTaxonomy,
    deleteTaxonomyBlocked: controller.deleteTaxonomyBlocked,
  };

  if (error && !taxonomies) return <LoadFailure message={t("Could not load taxonomies.")} detail={error} onRetry={load} t={t} className="jini-notice jini-notice-error" />;
  if (!taxonomies) return <div className="jini-notice">{t("Loading taxonomies…")}</div>;
  const list = namespaceList({ taxonomies, selectedTermId, setSelectedTermId, load, deleteState, menuPortalContainer, t, parts });

  return (
    <div className="jini-page" ref={setMenuPortalContainer}>
      <TaxonomyPageHeader formOpen={formOpen} setFormOpen={setFormOpen} publishButton={publishButton} t={t} />
      <TaxonomyNotices copyFeedback={copyFeedback} error={error} empty={taxonomies.length === 0} t={t} />

      {formOpen ? (
        <NewTaxonomyForm
          onCreated={() => {
            load();
            setFormOpen(false);
          }}
          t={t}
          useNewTaxonomyFormHook={parts.useNewTaxonomyFormHook}
        />
      ) : null}

      {/* Reserve the detail column only while a term is selected; otherwise the list fills the page. */}
      {selected ? (
        <div className="jini-settings-body">
          {list}
          <TermDetailPanel
            taxonomy={selected.taxonomy}
            term={selected.term}
            onRenamed={load}
            onMerged={() => {
              setSelectedTermId(null);
              load();
            }}
            t={t}
            parts={parts}
          />
        </div>
      ) : (
        list
      )}

      <TaxonomyDialogs controller={controller} />
    </div>
  );
}

/** The two delete confirm dialogs, fed straight from the screen's controller. */
function TaxonomyDialogs({ controller }: { controller: TaxonomyController }): JSX.Element {
  const { t } = controller;
  return (
    <>
      <TrashDialog
        target={controller.pendingDeleteTerm}
        bodyKey={'Move "{name}" to trash?'}
        handle="taxonomy-delete-term"
        pending={controller.deleteTermBusy}
        onConfirm={controller.confirmDeleteTerm}
        onCancel={() => controller.requestDeleteTerm(null)}
        t={t}
      />
      <TrashDialog
        target={controller.pendingDeleteTaxonomy}
        bodyKey={'Move "{name}" and its terms to trash?'}
        handle="taxonomy-delete-taxonomy"
        pending={controller.deleteTaxonomyBusy}
        onConfirm={controller.confirmDeleteTaxonomy}
        onCancel={() => controller.requestDeleteTaxonomy(null)}
        t={t}
      />
    </>
  );
}

