import { DataTable, type DataTableColumn } from "../../react/components/DataTable.js";
import { ConfirmDialog } from "../../react/components/ConfirmDialog/ConfirmDialog.js";
import { agentHandle, buildAgentListHandleMap } from "@jini-ai/core/agent-handles";
import { InfoTip } from "../../react/kit.js";

import type { AdminTrashItemDto } from "@jini-ai/core/contracts/site/cms-trash";

import type { AdminNavLabelTranslator } from "../../shell/lib/admin-nav-i18n.js";
import type { Translate } from "@jini-ai/core/text";
import { actorLabel, coverageLine, entityTypeLabel, itemSubtitle, retentionLine } from "./rules.js";
import type { TrashController } from "./hooks/use-trash.hooks.js";

import { interpolate } from '@jini-ai/core/text';
import { VIEWER_TIME_ZONE } from "../../shell/lib/viewer-time-zone.js";
/**
 * @file The Trash screen — markup only. Every piece of state lives in `hooks/use-trash.hooks.ts`.
 *
 * Replaces the `soon: true` Placeholder `panels.tsx` rendered for this nav entry since the tab was
 * added. Design of record: `ADS-memory/reports/2026-09-20-trash-delete-architecture.md`.
 *
 * The coverage line under the title is not decoration and is not behind a disclosure: phase 1
 * collects four of the seven kinds this admin can delete, so a user who deletes a widget and does
 * not find it here would otherwise conclude it is gone for good.
 * Owner update (2026-10-07): the original always-visible coverage requirement above is superseded
 * by the Users title's shared InfoTip pattern, keeping exceptions discoverable with less intro copy.
 */

/** The select-all checkbox that lives in the table's first header cell. */
function SelectAllHeader(props: { translate: Translate; allSelected: boolean; disabled: boolean; onToggle: () => void }) {
  const { translate } = props;
  return (
    <label className="jini-form-checkbox-field">
      <input
        type="checkbox"
        checked={props.allSelected}
        disabled={props.disabled}
        onChange={props.onToggle}
        {...agentHandle({ handle: "trash-select-all" }, {
          role: "checkbox",
          label: translate("Select every item shown"),
        })}
      />
      <span className="jini-visually-hidden">{translate("Select every item shown")}</span>
    </label>
  );
}

/** Builds the table's column descriptors. A plain function, not a hook-scoped closure. */
function trashColumns(props: {
  translate: Translate;
  selected: ReadonlySet<string>;
  allSelected: boolean;
  anyRows: boolean;
  onToggle: (id: string) => void;
  onToggleAll: () => void;
  handleForRow: (id: string) => string;
  actorUsernames: ReadonlyMap<string, string>;
  formatDeletedDate: (iso: string) => string;
}): DataTableColumn<AdminTrashItemDto>[] {
  const { translate } = props;
  return [
    {
      key: "select",
      header: (
        <SelectAllHeader
          translate={translate}
          allSelected={props.allSelected}
          disabled={!props.anyRows}
          onToggle={props.onToggleAll}
        />
      ),
      headerLabel: translate("Select every item shown"),
      cell: (item) => (
        <label className="jini-form-checkbox-field">
          <input
            type="checkbox"
            checked={props.selected.has(item.id)}
            onChange={() => props.onToggle(item.id)}
            {...agentHandle({ handle: `${props.handleForRow(item.id)}-select` }, {
              role: "checkbox",
              label: interpolate({ template: translate('Select "{title}"'), vars: { title: item.title } }),
            })}
          />
          <span className="jini-visually-hidden">{interpolate({ template: translate('Select "{title}"'), vars: { title: item.title } })}</span>
        </label>
      ),
    },
    {
      key: "title",
      header: translate("Title"),
      cell: (item) => {
        const subtitle = itemSubtitle({ translate, item });
        return (
          <>
            <div>{item.title}</div>
            {subtitle ? <div className="jini-muted-cell">{subtitle}</div> : null}
          </>
        );
      },
    },
    {
      key: "kind",
      header: translate("Kind"),
      cell: (item) => entityTypeLabel({ translate, entity: item }),
    },
    {
      key: "deleted",
      cellClassName: "date-cell",
      header: translate("Deleted"),
      cell: (item) => props.formatDeletedDate(item.trashedAt),
    },
    {
      key: "actor",
      header: translate("Deleted by"),
      cell: (item) => {
        const actor = actorLabel({ translate, item }, { knownUsernames: props.actorUsernames });
        // `title` is the plugin/agent id, as a tooltip — see `rules.ts`'s `actorLabel` doc for why
        // it no longer replaces the human-readable label outright.
        return actor.title ? <span title={actor.title}>{actor.label}</span> : actor.label;
      },
    },
    {
      key: "days",
      header: translate("Days left"),
      cell: (item) => item.daysRemaining ?? translate("Kept until deleted"),
    },
  ];
}

/** The toolbar: what the selection can have done to it. Both actions act on the SAME selection. */
function TrashToolbar(props: { controller: TrashController; selectedCount: number; translate: Translate }) {
  const { controller, selectedCount, translate } = props;
  const none = selectedCount === 0 || controller.busy;

  return (
    <div className="jini-toolbar jini-trash-toolbar" data-selection-empty={selectedCount === 0}>
      <span className="jini-muted-cell">
        {interpolate({ template: translate("{count} selected"), vars: { count: String(selectedCount) } })}
      </span>
      <button
        type="button"
        className="jini-btn-secondary"
        disabled={controller.refreshing || controller.busy}
        onClick={() => controller.refresh()}
        {...agentHandle({ handle: "trash-refresh" }, {
          role: "button",
          label: controller.refreshing ? translate("Refreshing…") : translate("Refresh"),
        })}
      >
        {controller.refreshing ? translate("Refreshing…") : translate("Refresh")}
      </button>
      <button
        type="button"
        className="jini-btn-secondary jini-trash-bulk-action"
        disabled={none}
        onClick={() => void controller.onRestoreSelected()}
        {...agentHandle({ handle: "trash-restore" }, { role: "button", label: translate("Restore") })}
      >
        {translate("Restore")}
      </button>
      <button
        type="button"
        className="jini-btn-danger jini-trash-bulk-action"
        disabled={none}
        onClick={() => controller.setPurgeConfirmOpen(true)}
        {...agentHandle({ handle: "trash-purge" }, { role: "button", label: translate("Delete permanently") })}
      >
        {translate("Delete permanently")}
      </button>
    </div>
  );
}

/** Loading / empty / populated, as a flat if-chain rather than nested ternaries. */
function TrashItemsView(props: { controller: TrashController; translate: Translate; formatDeletedDate: (iso: string) => string }) {
  const { controller, translate } = props;

  if (!controller.items) return controller.error ? null : <div className="jini-notice">{translate("Loading the Trash…")}</div>;
  if (controller.items.length === 0 && controller.nextCursor === null) {
    return (
      <div className="jini-card">
        <div className="jini-empty-state">
          <p>{translate("The Trash is empty.")}</p>
        </div>
      </div>
    );
  }

  const handleById = buildAgentListHandleMap({ prefix: "trash-row", ids: controller.items.map((item) => item.id) });

  return (
    <>
      <DataTable
        rows={controller.items}
        rowKey={(item) => item.id}
        columns={trashColumns({
          translate,
          selected: controller.selected,
          allSelected: controller.allSelected,
          anyRows: controller.items.length > 0,
          onToggle: controller.toggle,
          onToggleAll: controller.toggleAll,
          handleForRow: (id) => {
            const handle = handleById.get(id);
            if (handle === undefined) throw new Error(`trash item ${id} has no row handle`);
            return handle;
          },
          actorUsernames: controller.actorUsernames,
          formatDeletedDate: props.formatDeletedDate,
        })}
      />
      {controller.nextCursor ? (
        <button
          type="button"
          className="jini-btn-secondary"
          onClick={controller.loadMore}
          disabled={controller.loadingMore}
          {...agentHandle({ handle: "trash-load-more" }, { role: "button", label: translate("Load more") })}
        >
          {controller.loadingMore ? translate("Loading…") : translate("Load more")}
        </button>
      ) : null}
    </>
  );
}

/**
 * The permanent-deletion confirm modal. Stays mounted and is driven by `open`, the same shape
 * `@jini-ai/admin/comments/react`'s purge dialog uses.
 */
function TrashPurgeDialog(props: { controller: TrashController; selectedCount: number; translate: Translate }) {
  const { controller, selectedCount, translate } = props;
  return (
    <ConfirmDialog
      open={controller.purgeConfirmOpen}
      agentHandle="trash-purge-confirm"
      title={translate("Delete permanently?")}
      body={
        <p>
          {interpolate({ template: translate("{count} item(s) will be deleted permanently. This cannot be undone."), vars: {
            count: String(selectedCount),
          } })}
        </p>
      }
      confirmLabel={translate("Delete permanently")}
      tone="danger"
      pending={controller.busy}
      onConfirm={() => void controller.onPurgeConfirmed()}
      onCancel={() => controller.setPurgeConfirmOpen(false)}
    />
  );
}

/**
 * The Trash screen.
 *
 * `useTrashHook` is the DI seam every screen carries — a test mounts this component
 * with a controller built over a fake port instead of stubbing global `fetch`. Both props are required:
 * the host owns the controller binding and the bound sidebar-label translator.
 */
export interface TrashProps {
  useTrashHook: () => TrashController;
  translateAdminNavLabel: AdminNavLabelTranslator;
  formatDate?: ((required: { iso: string; locale: string }) => string) | undefined;
}

function formatTrashDate({ iso, locale }: { iso: string; locale: string }): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString(locale, { dateStyle: "medium", timeStyle: "short", timeZone: VIEWER_TIME_ZONE });
}

export function Trash({ useTrashHook, translateAdminNavLabel, formatDate = formatTrashDate }: TrashProps) {
  const controller = useTrashHook();
  const locale = controller.locale;
  const { t } = controller;
  const translate: Translate = (key) => t({ locale, key });
  const selectedCount = controller.selected.size;

  return (
    <div className="jini-page">
      <div className="jini-page-header">
        <div className="jini-page-header-text">
          <p className="jini-page-kicker">{translateAdminNavLabel({ locale: locale, key: "Administration" })}</p>
          <h1 className="jini-page-title">
            {translateAdminNavLabel({ locale: locale, key: "Trash" })}
            {/* Originally not behind a disclosure, on purpose — see this file's header.
                Owner update (2026-10-07): use the Users title's InfoTip to shorten the intro. */}
            <InfoTip label={coverageLine({ translate })} agentHandle="trash-coverage-info" />
          </h1>
          <p className="jini-page-description">
            {/* The window applies to items trashed now; older rows keep their stamp, hence the per-row days. */}
            {[retentionLine({ translate, retentionDays: controller.retentionDays }), translate("Each item shows how many days it has left.")]
              .filter((part): part is string => part !== null)
              .join(" ")}
          </p>
        </div>
      </div>

      {controller.error ? (
        <div className="jini-notice jini-notice-error" role="alert">
          {controller.error}
        </div>
      ) : null}
      {controller.notice ? <div className="jini-notice">{controller.notice}</div> : null}

      <TrashToolbar controller={controller} selectedCount={selectedCount} translate={translate} />
      <TrashItemsView controller={controller} translate={translate} formatDeletedDate={(iso) => formatDate({ iso, locale })} />
      <TrashPurgeDialog controller={controller} selectedCount={selectedCount} translate={translate} />
    </div>
  );
}
