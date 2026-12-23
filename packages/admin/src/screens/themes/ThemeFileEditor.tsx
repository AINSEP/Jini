import { useEffect, useRef, useState } from "react";
import type { Translate } from "@jini-ai/core/text";
import type { AdminRequestFn } from "../../contracts/admin-request.js";
import { VERSION_CONFLICT_MESSAGE } from "../../shell/lib/version-conflict.js";

interface EditorProps {
  request: AdminRequestFn;
  workspaceId: string;
  themeId: string;
  path: string;
  t: Translate;
}

interface FileSnapshot {
  content: string;
  hash?: string;
  editable?: boolean;
  supportsExpectedHash?: true;
}

/** Edit one theme source using the host's authenticated admin request. */
export function ThemeFileEditor({ workspaceId, themeId, path, request, t }: EditorProps) {
  const endpoint = `/workspaces/${encodeURIComponent(workspaceId)}/themes/${encodeURIComponent(themeId)}/file`;
  // Switching files must discard the old request callbacks along with the old hash.
  return <FileEditor key={JSON.stringify([endpoint, path])} {...{ endpoint, path, request, t }} />;
}

function saveError(cause: unknown) {
  const { code, message } = (cause as { code?: unknown; message?: unknown } | null) ?? {};
  if (typeof message === "string" && message.trim()) return message;
  if (code === "VERSION_CONFLICT") return VERSION_CONFLICT_MESSAGE;
  if (code === "VERSION_CHECK_UNAVAILABLE") return "This host cannot check the file version before saving.";
  return "Could not save this file.";
}

type FileProps = Pick<EditorProps, "request" | "path" | "t"> & { endpoint: string };

function FileEditor({ endpoint, path, request, t }: FileProps) {
  const [file, setFile] = useState<FileSnapshot>();
  const [draft, setDraft] = useState("");
  const [error, setError] = useState<string>();
  const [pending, setPending] = useState(true);
  const [attempt, setAttempt] = useState(0);
  // Hosts may bind a new request function on every render. Only an explicit reload replaces a draft.
  const client = useRef(request);
  client.current = request;
  useEffect(() => {
    let cancelled = false;
    setPending(true);
    client.current<FileSnapshot>({ path: `${endpoint}?path=${encodeURIComponent(path)}` })
      .then((loaded) => {
        if (cancelled) return;
        setFile(loaded);
        setDraft(loaded.content);
        setError(undefined);
      })
      .catch(() => { if (!cancelled) setError("Could not load this file."); })
      .finally(() => { if (!cancelled) setPending(false); });
    return () => { cancelled = true; };
  }, [attempt, endpoint, path]);

  async function save() {
    if (!file || pending || file.editable === false) return;
    setPending(true);
    try {
      const body = JSON.stringify({ path, content: draft, expectedHash: file.supportsExpectedHash ? file.hash : undefined });
      const saved = await request<{ hash?: string }>({ path: endpoint }, { init: { method: "PUT", body } });
      const conditional = file.supportsExpectedHash ? { supportsExpectedHash: true as const } : {};
      setFile({ content: draft, ...saved, ...conditional });
      setError(undefined);
    } catch (cause) {
      setError(saveError(cause));
    } finally {
      setPending(false);
    }
  }

  function reload() {
    if (file && draft !== file.content && !window.confirm(t("Reloading discards your unsaved changes."))) return;
    setAttempt(value => value + 1);
  }

  return <section aria-busy={pending}>
    {error && <div role="alert">{t(error)} <button type="button" disabled={pending}
      onClick={reload}>{t("Reload")}</button></div>}
    {file && <textarea aria-label={path} value={draft} readOnly={pending || file.editable === false}
      onChange={event => setDraft(event.target.value)} />}
    {file && file.editable !== false && <button type="button" disabled={pending || draft === file.content}
      onClick={() => void save()}>{t("Save")}</button>}
  </section>;
}
