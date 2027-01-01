import { useState } from 'react';
import { agentHandle } from '@jini-ai/core/agent-handles';
import { isReusableBlock } from '../../blocks.js';
import { BlockAction } from '../components/SaveAsReusableBlock.js';
import { BlockUses } from '../components/BlockUses.js';
import type { WidgetsLibraryController } from '../hooks/use-widgets-library.hooks.js';
import { LoadFailure } from '../../../react/components/LoadFailure.js';
import { useWidgetsLibraryView } from '../hooks/page-views.hooks.js';
import { ConfirmDialog } from "../../../react/components/ConfirmDialog/ConfirmDialog.js";
import { widgetsLibraryColumns } from '../components/WidgetTableColumns.js';
import { WidgetsLibraryHeader } from '../components/WidgetPageHeaders.js';
import { useWidgetsOptions } from '../hooks/WidgetsPorts.hooks.js';

import { DataTable } from "../../../react/components/DataTable.js";
import { useWiredWidgetsLibrary } from "../hooks/use-widgets-library.hooks.js";

/**
 * @file `WidgetsLibraryScreen` (`ui.spec.md` §2.1/§3.1/§4.1) — the widget library/list screen,
 * `/admin/widgets` — markup only. Mirrors `Menus.tsx`'s list-table/status-badge/header-action
 * shape exactly.
 *
 * State and the fetch live in `../hooks/use-widgets-library.hooks.ts`; the shared type-label
 * derivation lives in `../../rules.ts`. Delete always confirms first (`pendingTrash`/`ConfirmDialog`
 * below) and moves the widget to the Trash — there is no purge/force-purge escalation here any
 * more (2026-09-21, `trash-delete-architecture.md`): the server's widget purge route was removed,
 * a trashed widget is hidden from this list by the server, and the Trash screen owns
 * restore/purge from here.
 */
export interface WidgetsLibraryProps {
  /**
   * Dependency injection seam for tests — the same convention `Posts.tsx`'s `usePostsHook` uses.
   * Defaulted to the real hook, so production callers pass nothing and behave exactly as before.
   */
  useWidgetsLibraryHook?: typeof useWiredWidgetsLibrary | undefined;
  useWidgetsLibraryViewHook?: typeof useWidgetsLibraryView | undefined;
  useWidgetsOptionsHook?: typeof useWidgetsOptions | undefined;
}

import { WidgetsLibraryNotices } from '../components/WidgetsLibraryNotices.js';

export default function WidgetsLibrary({ useWidgetsLibraryHook = useWiredWidgetsLibrary, useWidgetsLibraryViewHook = useWidgetsLibraryView, useWidgetsOptionsHook = useWidgetsOptions }: WidgetsLibraryProps = {}) {
  const options = useWidgetsOptionsHook();
  const view = useWidgetsLibraryViewHook({ useWidgetsLibraryHook });
  const { widgets, error, reload, t } = view;
  if (error && !widgets) return <LoadFailure message={t("Could not load widgets.")} detail={error} onRetry={reload} t={t} />;
  if (!widgets) return <div className="notice">{t("Loading widgets…")}</div>;

  return <LoadedLibrary view={view} widgets={widgets} options={options} />;
}

function LoadedLibrary({ view, widgets, options }: {
  view: ReturnType<typeof useWidgetsLibraryView>;
  widgets: NonNullable<WidgetsLibraryController['widgets']>;
  options: ReturnType<typeof useWidgetsOptions>;
}) {
  const { blocks, error, skippedCount, skippedIds, createType, setCreateType, requestTrash, t, rowHandleById } = view;
  const { widgetTypes, headerActions, statusLabel } = options;
  const [onlyBlocks, setOnlyBlocks] = useState(false);
  const filtered = Boolean(blocks && onlyBlocks);
  const rows = filtered ? widgets.filter(isReusableBlock) : widgets;
  const actions = blocks ? <>
    {headerActions}
    <button type="button" className={onlyBlocks ? "btn-primary" : "btn-secondary"}
      aria-pressed={onlyBlocks} onClick={() => setOnlyBlocks(value => !value)}
      {...agentHandle({ handle: 'widgets-block-filter' }, { role: 'button', label: t('Reusable blocks') })}>
      {t('Reusable blocks')}
    </button>
    <BlockAction api={blocks} t={t} />
  </> : headerActions;
  return (
    <div className="page">
      <WidgetsLibraryHeader t={t} headerActions={actions} createType={createType} setCreateType={setCreateType} widgetTypes={widgetTypes} />
      <WidgetsLibraryNotices error={error} skippedCount={skippedCount} skippedIds={skippedIds} t={t} />
      <DataTable
        rows={rows}
        rowKey={(widget) => widget.id}
        empty={
          <div className="card">
            <div className="empty-state">
              <p>{filtered ? t("No reusable blocks yet.") : t("No widgets yet.")}</p>
              <p className="page-description">{t("Create one above to get started.")}</p>
            </div>
          </div>
        }
        columns={widgetsLibraryColumns({ t, widgetTypes, statusLabel, rowHandleById, requestTrash, rows, blocks: Boolean(blocks) })}
      />
      <TrashDialog {...view} />
    </div>
  );
}

function TrashDialog({ pendingTrash, trashing, confirmTrash, cancelTrash, t, blocks, conflict }: WidgetsLibraryController) {
  const [busy, setBusy] = useState(false);
  const [cleared, setCleared] = useState<typeof conflict>();
  const blocked = conflict && conflict !== cleared;
  let body;
  if (pendingTrash && blocks && conflict) {
    body = <>
      {blocked && <p role="alert">{t('Separate or remove each use before moving this block to trash.')}</p>}
      <BlockUses api={blocks} id={pendingTrash.id} uses={conflict.uses} disabled={trashing} t={t} onBusy={setBusy} onEmpty={() => setCleared(conflict)} />
    </>;
  } else if (pendingTrash) {
    body = <p>{t('Move "{title}" to trash?').replace("{title}", () => pendingTrash.title)}</p>;
  }
  return <ConfirmDialog
    open={pendingTrash !== null} agentHandle="widgets-trash"
    title={blocked ? t('Block still in use') : t("Move to trash?")}
    body={body} confirmLabel={conflict ? t('Retry') : t("Move to trash")} destructive pending={trashing || busy}
    onConfirm={confirmTrash} onCancel={cancelTrash}
  />;
}
