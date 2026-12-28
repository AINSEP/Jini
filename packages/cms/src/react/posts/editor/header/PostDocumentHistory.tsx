import { createConsoleLogger } from "@jini-ai/core/primitives";
import { useId, useState } from "react";
import type { Translate } from "@jini-ai/core/text";
import { extractPostPlainText } from "../../../../posts/search.js";

const logger = createConsoleLogger({ prefix: "[post-history]" });

export interface PostDocumentSnapshot {
  title: string;
  bodyJson: unknown;
}

export interface PostDocumentHistoryProps {
  current: PostDocumentSnapshot & { version: number };
  revisions: readonly {
    id: string;
    seq: number;
    recordedAt: string;
    document: PostDocumentSnapshot;
  }[];
  confirmRestore?: () => boolean;
  onRestore?: (input: { revisionId: string; expectedVersion: number }) => Promise<void>;
  t: Translate;
}

export function PostDocumentHistory({ current, revisions, onRestore, confirmRestore, t }: PostDocumentHistoryProps) {
  const selectId = useId();
  const [selectedId, setSelectedId] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(false);
  const selected = revisions.find((revision) => revision.id === selectedId);

  async function restore() {
    // History can refresh while the selector is open, so only submit a visible revision.
    if (!selected || !onRestore || saving) return;
    // Restoring the saved document must honor the editor’s unsaved work guard.
    if (confirmRestore?.() === false) return;
    setSaving(true);
    setError(false);
    try {
      await onRestore({ revisionId: selected.id, expectedVersion: current.version });
      setSelectedId("");
    } catch (error) {
      logger.warn({ message: "Could not restore the selected revision." }, { error });
      setError(true);
    } finally {
      setSaving(false);
    }
  }

  return (
    <details>
      <summary>{t("Revision history")}</summary>
      <label htmlFor={selectId}>{t("Compare with saved document")}</label>
      <select id={selectId} value={selectedId} disabled={saving} onChange={(event) => {
        setSelectedId(event.target.value);
        setError(false);
      }}>
        <option value="">{t("Choose a revision")}</option>
        {revisions.map(({ id, seq, recordedAt }) => (
          <option key={id} value={id}>{seq} · {recordedAt}</option>
        ))}
      </select>
      {selected && (
        <div>
          <DocumentSnapshot label={t("Selected revision")} document={selected.document} t={t} />
          <DocumentSnapshot label={t("Saved document")} document={current} t={t} />
          {onRestore && (
            <button type="button" disabled={saving} onClick={() => void restore()}>
              {t("Restore title and document")}
            </button>
          )}
        </div>
      )}
      {error && <p role="alert">{t("Could not restore the revision. Refresh the saved document and try again.")}</p>}
    </details>
  );
}

function DocumentSnapshot({ label, document, t }: { label: string; document: PostDocumentSnapshot; t: Translate }) {
  const text = extractPostPlainText({ bodyJson: document.bodyJson });
  return (
    <section aria-label={label}>
      <h3>{label}</h3>
      <p>{document.title}</p>
      <p>{text || t("No text in this document.")}</p>
      <details>
        <summary>{t("Document structure")}</summary>
        <pre>{JSON.stringify(document.bodyJson, null, 2)}</pre>
      </details>
    </section>
  );
}
