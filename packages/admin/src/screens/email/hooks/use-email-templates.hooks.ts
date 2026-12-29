import { useContentRefreshSubscription } from "../../../shell/hooks/use-content-refresh-subscription.hooks.js";
import { useCallback, useMemo, useRef, useState } from "react";

import type { EmailApi, EmailTemplateSummary } from "../email-api.types.js";
import { errorMessage, useLoad, type LoadView, type EmailLoadApiError } from "./email-load.hooks.js";
import { useContentRefreshSubscription } from "../../../shell/hooks/use-content-refresh-subscription.hooks.js";

/**
 * @file Templates list state — the Pages list's shape (`features/pages/hooks/use-pages.hooks.ts`):
 * list, New (creates, then opens the editor), Rename, Move to trash. A template is a `posts` row,
 * so trash is the generic Trash move and it can be restored from Trash.
 */

/** The admin route of one template's editor. */
export function templateEditorPath({ id }: { id: string }, _options = {}): string {
  return `/email/templates/${encodeURIComponent(id)}`;
}

type TemplatePage = Awaited<ReturnType<EmailApi["listTemplates"]>>;

export interface EmailTemplatesController {
  /** Re-reads after a failed load; the box's Try again. */
  reload?: (() => unknown) | undefined;
  view: LoadView<TemplatePage>;
  loadMore?: (() => Promise<void>) | undefined;
  loadingMore?: boolean;
  error: string | null;
  creating: boolean;
  create: () => Promise<void>;
  renaming: { template: EmailTemplateSummary; name: string; pending: boolean } | null;
  startRename: (template: EmailTemplateSummary | null) => void;
  setRenameName: (name: string) => void;
  confirmRename: () => Promise<void>;
  pendingTrash: EmailTemplateSummary | null;
  setPendingTrash: (template: EmailTemplateSummary | null) => void;
  trashing: boolean;
  confirmTrash: () => Promise<void>;
}

/**
 * @param required.api - the Email API port; a fake in tests.
 * @param required.ApiError - the host's transport error class.
 * @param required.open - where a new template goes; the host's router in production.
 * @param optional.newName - the new template's name (already translated by the caller).
 */
export function useEmailTemplates(
  required: { api: Pick<EmailApi, "listTemplates" | "createTemplate" | "renameTemplate" | "trashTemplate">; ApiError: EmailLoadApiError; open: (path: string) => void },
  optional: { newName?: string } = {},
): EmailTemplatesController {
  const { api, ApiError, open } = required;
  const newName = optional.newName ?? "Untitled email";
  const { view, reload, setData } = useLoad({ ApiError, load: useCallback(() => api.listTemplates(), [api]) });
  useContentRefreshSubscription({ resource: "email-templates", onRefresh: reload });
  // Keep newly loaded pages if a rename or trash request finishes after pagination.
  const currentView = useRef(view);
  currentView.current = view;
  const [error, setError] = useState<string | null>(null);
  const { loadingMore, loadMore } = useMoreTemplates({ api, ApiError, view, setData, setError });
  const [creating, setCreating] = useState(false);
  const [renaming, setRenaming] = useState<EmailTemplatesController["renaming"]>(null);
  const [pendingTrash, setPendingTrash] = useState<EmailTemplateSummary | null>(null);
  const [trashing, setTrashing] = useState(false);

  const create = useCallback(async () => {
    setCreating(true);
    setError(null);
    try {
      const created = await api.createTemplate({ name: newName });
      open(templateEditorPath({ id: created.id }));
    } catch (failure) {
      setError(errorMessage({ error: failure, ApiError }));
    } finally {
      setCreating(false);
    }
  }, [api, newName, open]);

  const startRename = useCallback((template: EmailTemplateSummary | null) => {
    setError(null);
    setRenaming(template ? { template, name: template.name, pending: false } : null);
  }, []);
  const setRenameName = useCallback((name: string) => setRenaming((current) => (current ? { ...current, name } : current)), []);

  const confirmRename = useCallback(async () => {
    if (!renaming || renaming.pending) return;
    const name = renaming.name.trim();
    if (!name || name === renaming.template.name) {
      setRenaming(null);
      return;
    }
    setRenaming({ ...renaming, pending: true });
    try {
      const updated = await api.renameTemplate({ id: renaming.template.id, name, expectedVersion: renaming.template.version });
      const latest = currentView.current;
      if (latest.kind === "loaded") setData({ ...latest.data, templates: latest.data.templates.map((row) => (row.id === updated.id ? { ...row, name: updated.name, version: updated.version, updatedAt: updated.updatedAt } : row)) });
      setRenaming(null);
    } catch (failure) {
      setError(errorMessage({ error: failure, ApiError }));
      setRenaming(null);
      reload();
    }
  }, [api, renaming, setData, reload]);

  const confirmTrash = useCallback(async () => {
    if (!pendingTrash) return;
    setTrashing(true);
    setError(null);
    try {
      await api.trashTemplate({ id: pendingTrash.id });
      const latest = currentView.current;
      if (latest.kind === "loaded") setData({ ...latest.data, templates: latest.data.templates.filter((row) => row.id !== pendingTrash.id) });
    } catch (failure) {
      setError(errorMessage({ error: failure, ApiError }));
    } finally {
      setTrashing(false);
      setPendingTrash(null);
    }
  }, [api, pendingTrash, setData]);

  return useMemo(() => ({
    view, reload, loadingMore, loadMore, error, creating, create, renaming, startRename, setRenameName, confirmRename, pendingTrash, setPendingTrash, trashing, confirmTrash,
  }), [view, reload, loadingMore, loadMore, error, creating, create, renaming, startRename, setRenameName, confirmRename, pendingTrash, trashing, confirmTrash]);
}

function useMoreTemplates({ api, ApiError, view, setData, setError }: {
  api: Pick<EmailApi, "listTemplates">; ApiError: EmailLoadApiError; view: LoadView<TemplatePage>;
  setData: (page: TemplatePage) => void; setError: (error: string | null) => void;
}) {
  const [loadingMore, setLoadingMore] = useState(false);
  const inFlight = useRef(false);
  const current = useRef({ view, api });
  current.current = { view, api };
  const loadMore = useCallback(async () => {
    if (inFlight.current || view.kind !== "loaded" || !view.data.nextCursor) return;
    inFlight.current = true;
    setLoadingMore(true);
    setError(null);
    try {
      const next = await api.listTemplates({ cursor: view.data.nextCursor });
      // A reload or a local write may already have replaced this list.
      if (current.current.view !== view || current.current.api !== api) return;
      const shown = new Set(view.data.templates.map(({ id }) => id));
      setData({ ...next, templates: [...view.data.templates, ...next.templates.filter(({ id }) => !shown.has(id))] });
    } catch (failure) {
      if (current.current.view === view && current.current.api === api) setError(errorMessage({ error: failure, ApiError }));
    } finally {
      inFlight.current = false;
      setLoadingMore(false);
    }
  }, [api, ApiError, view, setData, setError]);
  return { loadingMore, loadMore };
}
