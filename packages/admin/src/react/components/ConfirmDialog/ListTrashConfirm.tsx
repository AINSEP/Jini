import { ConfirmDialog } from "./ConfirmDialog.js";

/** Both content lists use the same soft-delete disclosure and row-specific pending state. */
export function ListTrashConfirm({ pendingDelete, rowSavingId, onConfirm, onCancel, t, agentHandle }: {
  pendingDelete: { id: string; title: string } | null;
  rowSavingId: string | null;
  onConfirm: () => void | Promise<void>;
  onCancel: () => void;
  t: (key: string) => string;
  agentHandle: string;
}, _options = {}) {
  return (
    <ConfirmDialog
      open={pendingDelete !== null}
      agentHandle={agentHandle}
      title={t("Move to trash?")}
      body={pendingDelete ? (
        <p>
          {t("Move")} &quot;{pendingDelete.title}&quot; {t("to trash? It will disappear from the site and from this list.")}
        </p>
      ) : null}
      confirmLabel={t("Move to trash")}
      destructive
      pending={pendingDelete !== null && rowSavingId === pendingDelete.id}
      onConfirm={onConfirm}
      onCancel={onCancel}
    />
  );
}
