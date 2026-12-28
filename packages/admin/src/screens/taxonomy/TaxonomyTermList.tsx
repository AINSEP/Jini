import type { AdminTaxonomyWithTerms, AdminTerm } from "./api/taxonomy-api.types.js";
import type { JSX, KeyboardEvent } from "react";
import { TaxonomyRowMenu } from "./TaxonomyRowMenu.js";
import { agentHandle, buildAgentListHandles } from "@jini-ai/core/agent-handles";
import { termDepth } from "./rules.js";
import type { TaxonomyController } from "./hooks/use-taxonomy.hooks.js";
import type { NewTermFormController } from "./hooks/use-new-term-form.hooks.js";
import type { TaxonomyScreenHooks, TaxonomyScreenParts, Translate } from "./taxonomy-screen-parts.js";
import { distinctRowNames } from "../../core/distinct-row-names.js";

/**
 * @file The Categories & Tags screen's taxonomy list (`Taxonomy.tsx` mounts it): one card per
 * taxonomy with its term rows, row menus, blocked-delete notices and collapsed add-term form.
 */

/** Code-health pass (2026-10-20): this and the three other local components' props used to carry a
 *  `use…Hook` field that nothing could pass. They now receive their hook through the screen's
 *  required {@link TaxonomyScreenHooks}, which the host binds once at the `<Taxonomy>` call site. */
interface NewTermFormProps {
  taxonomy: AdminTaxonomyWithTerms;
  onCreated: () => void;
  /** This group's own distinct handle base — computed once, across every rendered group, by
   *  `namespaceList` (via `buildAgentListHandles`) and passed down; a `Set`-based uniqueness
   *  search only works when it runs once over the whole list, not once per `NewTermForm` instance. */
  agentBase: string;
  /** The taxonomy's name, numbered when another group shares it; names this group's trigger. */
  rowName: string;
  /** Translator closure — see `Taxonomy()`'s own `t`. */
  t: Translate;
  useNewTermFormHook: TaxonomyScreenHooks["useNewTermFormHook"];
}

function NewTermForm(props: NewTermFormProps): JSX.Element {
  const { taxonomy, onCreated, agentBase: base, t } = props;
  const form = props.useNewTermFormHook({ taxonomy, onCreated });

  // Collapsed resting state — see this hook's own comment for why every group's form now starts
  // closed instead of permanently open. `.btn-ghost` (not `.btn-secondary`): this trigger sits
  // inline in the group's own flow, not in a `.page-actions` header slot, so it reads as a quiet
  // "add a row" affordance rather than a page-level action.
  if (!form.open) {
    return (
      <button
        type="button"
        className="jini-btn-ghost jini-taxonomy-add-term-trigger"
        aria-label={`${t("+ Add term")}: ${props.rowName}`}
        onClick={() => form.setOpen(true)}
        {...agentHandle({ handle: `${base}-open` }, {
          role: "button",
          label: `Open the "add term" form for the "${taxonomy.taxonomy.name}" taxonomy`,
        })}
      >
        {t("+ Add term")}
      </button>
    );
  }

  return <NewTermFormFields taxonomy={taxonomy} base={base} t={t} form={form} />;
}

/** The open new-term form — split out of `NewTermForm`, which keeps the hook and the collapsed trigger. */
function NewTermFormFields({ taxonomy, base, t, form }: {
  taxonomy: AdminTaxonomyWithTerms;
  base: string;
  t: Translate;
  form: NewTermFormController;
}): JSX.Element {
  const { setOpen, name, setName, parentId, setParentId, error, saving, submit } = form;
  return (
    <form className="jini-notice jini-taxonomy-new-term-form" onSubmit={submit}>
      <label htmlFor={`new-term-name-${taxonomy.taxonomy.id}`}>
        {t("New term in {name}").replace("{name}", () => taxonomy.taxonomy.name)}
      </label>
      <span className="jini-editor-actions">
        <input
          id={`new-term-name-${taxonomy.taxonomy.id}`}
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder={t("Term name")}
          autoFocus
          {...agentHandle({ handle: `${base}-name` }, { role: "field", label: "The new term's name" })}
        />
        {taxonomy.taxonomy.hierarchical ? (
          <select
        aria-label={t("Parent term")}
            value={parentId}
            onChange={(e) => setParentId(e.target.value)}
            {...agentHandle({ handle: `${base}-parent` }, {
              role: "field",
              label: "The new term's parent term, or top level — set with page.select_option, not click",
            })}
          >
            <option value="">{t("(top level)")}</option>
            {taxonomy.terms.map((term) => (
              <option key={term.id} value={term.id}>
                {term.name}
              </option>
            ))}
          </select>
        ) : null}
        {/* Secondary — repeated once per taxonomy group, not this page's one headline create
            ("Create taxonomy" above owns that). */}
        <button
          type="submit"
          className="jini-btn-secondary"
          disabled={saving}
          {...agentHandle({ handle: `${base}-submit` }, { role: "button", label: "Add this term to the taxonomy" })}
        >
          {saving ? t("Saving…") : t("Add term")}
        </button>
        <button
          type="button"
          className="jini-btn-ghost"
          onClick={() => setOpen(false)}
          disabled={saving}
          {...agentHandle({ handle: `${base}-cancel` }, { role: "button", label: "Close this form without adding a term" })}
        >
          {t("Cancel")}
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

/** The five `useTaxonomy` fields the list needs to offer the delete actions and show a blocked reason. */
type TaxonomyDeleteState = Pick<TaxonomyController,
  "copyHtmlEmbed" | "requestDeleteTerm" | "deleteTermBlocked" | "requestDeleteTaxonomy" | "deleteTaxonomyBlocked">;

/** What one taxonomy group and its term rows read from the list. */
interface TaxonomyListContext {
  selectedTermId: string | null;
  setSelectedTermId: (id: string) => void;
  load: () => void;
  deleteState: TaxonomyDeleteState;
  menuPortalContainer: HTMLElement | null;
  t: Translate;
  parts: TaxonomyScreenParts;
}

/** The list context plus the distinct names its rows' buttons use, by taxonomy and term id. */
type NamedListContext = TaxonomyListContext & {
  taxonomyNames: ReadonlyMap<string, string>;
  termNames: ReadonlyMap<string, string>;
};

/** Build the shared list markup and allocate collision-free handles across every group and term.
 * This plain render helper has no hook access; handle allocation is linear in the rendered list.
 */
export function namespaceList({ taxonomies, ...context }: TaxonomyListContext & { taxonomies: AdminTaxonomyWithTerms[] }): JSX.Element {
  // Allocate across the full list so IDs with identical slugs still receive distinct handles.
  const taxonomyIds = taxonomies.map((group) => group.taxonomy.id);
  const newTermFormBases = buildAgentListHandles({ prefix: "taxonomy-new-term", ids: taxonomyIds });
  const taxonomyMenuHandles = buildAgentListHandles({ prefix: "taxonomy-menu", ids: taxonomyIds });
  // Term ids are globally unique across every taxonomy, not scoped per group — same reasoning
  // `TermPicker` documents for its own flat `term-picker-term` list.
  const termHandles = buildAgentListHandles({ prefix: "taxonomy-term", ids: taxonomies.flatMap((group) => group.terms.map((term) => term.id)) }
  );
  let termHandleIndex = 0;
  const named: NamedListContext = {
    ...context,
    taxonomyNames: distinctRowNames({ rows: taxonomies, id: group => group.taxonomy.id, name: group => group.taxonomy.name }),
    termNames: distinctRowNames({ rows: taxonomies.flatMap(group => group.terms), id: term => term.id, name: term => term.name }),
  };

  return (
    <div className="jini-settings-namespace-list">
      {taxonomies.map((group, groupIndex) => {
        // Consumed in rendered (group, then term) order, matching how `termHandles` was
        // built above via the identical `flatMap` order.
        const groupTermHandles = termHandles.slice(termHandleIndex, termHandleIndex + group.terms.length);
        termHandleIndex += group.terms.length;
        return (
          <TaxonomyGroup
            key={group.taxonomy.id}
            group={group}
            menuHandle={taxonomyMenuHandles[groupIndex]!}
            newTermFormBase={newTermFormBases[groupIndex]!}
            termHandles={groupTermHandles}
            context={named}
          />
        );
      })}
    </div>
  );
}

/** One taxonomy's card: its header, its blocked-delete notices, its term rows and its add-term form. */
function TaxonomyGroup({ group, menuHandle, newTermFormBase, termHandles, context }: {
  group: AdminTaxonomyWithTerms;
  menuHandle: string;
  newTermFormBase: string;
  termHandles: string[];
  context: NamedListContext;
}): JSX.Element {
  const { deleteState, t } = context;
  const byId = new Map(group.terms.map((term) => [term.id, term]));
  return (
    <section className="jini-settings-namespace-group jini-taxonomy-namespace-group">
      <TaxonomyGroupHeader group={group} menuHandle={menuHandle} context={context} />
      {deleteState.deleteTaxonomyBlocked?.taxonomyId === group.taxonomy.id ? (
        <p className="jini-notice jini-notice-error" role="alert">
          {t("Can't delete")} &quot;{group.taxonomy.name}&quot;: {deleteState.deleteTaxonomyBlocked.state.message}
        </p>
      ) : null}
      {group.terms.length === 0 ? (
        <p className="jini-muted-cell">{t("No terms yet.")}</p>
      ) : (
        <ul className="jini-settings-row-list jini-taxonomy-term-list">
          {group.terms.map((term, index) => (
            <TaxonomyTermRow key={term.id} group={group} term={term} byId={byId} termHandle={termHandles[index]!} context={context} />
          ))}
        </ul>
      )}
      {deleteState.deleteTermBlocked && byId.has(deleteState.deleteTermBlocked.termId) ? (
        <p className="jini-notice jini-notice-error" role="alert">
          {t("Can't delete")} &quot;{byId.get(deleteState.deleteTermBlocked.termId)?.name}&quot;:{" "}
          {deleteState.deleteTermBlocked.state.message}
        </p>
      ) : null}
      <NewTermForm taxonomy={group} rowName={context.taxonomyNames.get(group.taxonomy.id)!} onCreated={context.load} agentBase={newTermFormBase} t={t} useNewTermFormHook={context.parts.useNewTermFormHook} />
    </section>
  );
}

/** A group's name, its "Copy HTML embed" button and its "Delete taxonomy" row menu. */
function TaxonomyGroupHeader({ group, menuHandle, context }: {
  group: AdminTaxonomyWithTerms;
  menuHandle: string;
  context: NamedListContext;
}): JSX.Element {
  const { deleteState, menuPortalContainer, t } = context;
  const rowName = context.taxonomyNames.get(group.taxonomy.id)!;
  return (
    <div className="jini-taxonomy-namespace-group-header">
      <h2>{group.taxonomy.name}</h2>
      <div className="jini-page-actions">
      <button type="button" className="jini-btn-secondary" aria-label={`${t("Copy HTML embed")}: ${rowName}`} onClick={() => deleteState.copyHtmlEmbed({ taxonomy: group.taxonomy })}>{t("Copy HTML embed")}</button>
      <TaxonomyRowMenu useTaxonomyRowMenuHook={context.parts.useTaxonomyRowMenuHook}
        portalContainer={menuPortalContainer}
        triggerLabel={t('Actions for taxonomy "{name}"').replace("{name}", () => rowName)}
        agentHandle={menuHandle}
        items={[
          {
            key: "delete",
            label: t("Delete taxonomy"),
            destructive: true,
            onSelect: () => deleteState.requestDeleteTaxonomy(group.taxonomy),
          },
        ]}
      />
      </div>
    </div>
  );
}

/**
 * A term row's indent depth and the parent name its accessible name announces.
 * @param required - The row's group, term and the group's id-to-term map.
 * @returns `depth` (0 on a flat taxonomy) and `parentName` (only on a hierarchical one).
 */
function termRowPlacement({ group, term, byId }: { group: AdminTaxonomyWithTerms; term: AdminTerm; byId: Map<string, AdminTerm> }): {
  depth: number;
  parentName: string | undefined;
} {
  const depth = group.taxonomy.hierarchical ? termDepth({ term, byId }) : 0;
  // Gated on `hierarchical` for the same reason `depth` is: a term's `parentId` can
  // still be set on a taxonomy that has since been switched to flat (or seeded with
  // one before hierarchical mode existed), and this row renders with zero
  // indentation either way. Without this gate the `aria-label` below announced a
  // "subcategory of" relationship a screen-reader user could not corroborate from
  // the (unindented) visual layout — an accessibility mismatch between the two
  // channels describing the same row.
  const parentName =
    group.taxonomy.hierarchical && term.parentId ? byId.get(term.parentId)?.name : undefined;
  return { depth, parentName };
}

/** One term's row: select on click/Enter/Space, its status pill and its "Delete term" row menu. */
function TaxonomyTermRow({ group, term, byId, termHandle, context }: {
  group: AdminTaxonomyWithTerms;
  term: AdminTerm;
  byId: Map<string, AdminTerm>;
  termHandle: string;
  context: NamedListContext;
}): JSX.Element {
  const { selectedTermId, setSelectedTermId, deleteState, menuPortalContainer, t, parts } = context;
  const { StatusLabel } = parts;
  const { depth, parentName } = termRowPlacement({ group, term, byId });
  const isSelected = selectedTermId === term.id;
  const rowName = context.termNames.get(term.id)!;
  return (
    <li
      // Each row supports Enter/Space; aria-current exposes selection without a composite widget.
      role="button"
      className={`jini-settings-row${isSelected ? " is-selected" : ""}`}
      style={depth > 0 ? { marginLeft: `${depth * 1.1}rem` } : undefined}
      // Exclude the adjacent status text from the row's accessible name.
      aria-label={parentName ? `${rowName}, subcategory of ${parentName}` : rowName}
      onClick={() => setSelectedTermId(term.id)}
      onKeyDown={(e) => selectOnActivationKey({ event: e, select: () => setSelectedTermId(term.id) })}
      tabIndex={0}
      aria-current={isSelected ? "true" : undefined}
    >
      {/* A label-span handle avoids the agent driver adopting the descendant menu button;
          clicking the label bubbles to the row's selection action. */}
      <span
        className="jini-settings-row-key"
        {...agentHandle({ handle: termHandle }, {
          role: "button",
          label: "Select this term to view and edit its details",
        })}
      >
        {term.name}
      </span>
      <span className={`jini-status jini-status-${term.status}`}><StatusLabel value={term.status} /></span>
      {/* Menu clicks must not also select the row behind the popup. */}
      <span onClick={(e) => e.stopPropagation()}>
        <TaxonomyRowMenu useTaxonomyRowMenuHook={parts.useTaxonomyRowMenuHook}
          portalContainer={menuPortalContainer}
          triggerLabel={t('Actions for term "{name}"').replace("{name}", () => rowName)}
          agentHandle={`${termHandle}-menu`}
          items={[
            {
              key: "delete",
              label: t("Delete term"),
              destructive: true,
              onSelect: () => deleteState.requestDeleteTerm(term),
            },
          ]}
        />
      </span>
    </li>
  );
}

/**
 * A term row's keyboard select: Enter or Space on the row itself (not on its row-menu trigger).
 * @param required - The key event and the row's select action.
 */
function selectOnActivationKey({ event, select }: { event: KeyboardEvent<HTMLLIElement>; select: () => void }): void {
  if (event.target !== event.currentTarget) return;
  if (event.key === "Enter" || event.key === " ") {
    event.preventDefault();
    select();
  }
}

