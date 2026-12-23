import { recordFailureCopy, type ErrorReporter } from '@jini-ai/core/errors/reporter';
import { createConsoleLogger, type Logger } from '@jini-ai/core/primitives';

import { useFetchQuery, useFetchMutation, useCachedLoader } from "../../../react/kit.js";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import type { AgentPluginMemoryPort, PluginMemoryListing } from "./agent-plugin-memory-port.hooks.js";

import { type Translate } from '@jini-ai/core/text';
const memoryLogger = createConsoleLogger({ prefix: "[agent-plugin-memory]" });

type MemoryStatus = { pluginId: string; message: string } | null;

function memoryStatusMessage({ pluginId, status, error, listing, t }: {
  pluginId: string;
  status: MemoryStatus;
  error: Error | null;
  listing: PluginMemoryListing | null;
  t: Translate;
}, _optional = {}): string | null {
  if (status?.pluginId === pluginId) return status.message;
  if (error) return t("Could not load memory.");
  if (!listing) return t("Loading memory…");
  return null;
}

export function useAgentPluginMemory(required: { pluginId: string; port: AgentPluginMemoryPort; t: Translate; describeApiError: (required: { e: unknown; fallback: string }, optional?: Record<string, never>) => string }, { logger = memoryLogger, reporter }: { logger?: Pick<Logger, "error">; reporter?: Pick<ErrorReporter, "record"> } = {}) {
  const { pluginId, port, t, describeApiError } = required;
  const fieldId = useId();
  const key = useMemo(() => ["agent-plugins", "memory", pluginId] as const, [pluginId]);
  const fetchMemory = useCallback(() => port.read({ pluginId }), [port, pluginId]);
  const query = useFetchQuery({ key, fetch: fetchMemory }, { staleTime: 0 });
  const loader = useCachedLoader({ key, fetch: fetchMemory }, { staleTime: 0 });
  const write = useFetchMutation({ run: ({ input }: { input: { pluginId: string; entryPath: string; text: string } }) => port.saveNote(input) }, { invalidates: [key] });
  const [draft, setDraft] = useState({ pluginId, entryPath: "project.md", text: "" });
  const [status, setStatus] = useState<MemoryStatus>(null);
  const [savingId, setSavingId] = useState<string | null>(null);
  const generation = useRef(0);
  const hydrated = useRef<string | null>(null);
  const saving = useRef(false);
  const loadErrorMessage = t("Could not load memory.");
  useEffect(() => {
    generation.current++;
    setStatus(null);
    return () => { generation.current++; };
  }, [pluginId, port]);
  useEffect(() => {
    let cancelled = false;
    // Notes have no version check: filling from retained data could silently overwrite a newer note.
    // Join the fresh read and hydrate once; later listing refreshes never replace typed text.
    void loader.load().then(listing => {
      if (cancelled || hydrated.current === pluginId) return;
      const first = listing.notes.find(file => file.relativePath === "project.md") ?? listing.notes[0];
      hydrated.current = pluginId;
      setDraft({ pluginId, entryPath: first?.relativePath ?? "project.md", text: first?.text ?? "" });
    }, () => { /* The reactive query exposes this read's error. */ })
      .catch((error: unknown) => {
        const message = recordFailureCopy({
          error, step: "Apply loaded plugin notes", operation: "admin.plugin-memory", message: loadErrorMessage,
        }, { reporter });
        logger.error({ message });
        if (!cancelled) setStatus({ pluginId, message });
      });
    return () => { cancelled = true; };
  }, [pluginId, loader, loadErrorMessage, logger, reporter]);
  const listing = query.data ?? null;
  const empty = emptyMemoryMessages({ listing, t });
  const current = draft.pluginId === pluginId ? draft : { pluginId, entryPath: "project.md", text: "" };
  const setText = ({ text }: { text: string }, _optional = {}) => setDraft({ ...current, text });
  const savedText = (path: string) => listing?.notes.find(file => file.relativePath === path)?.text;
  // B218: renaming and opening are separate actions. Typing in the filename field renames the open
  // draft, so its text always comes along (it is the same note under a new name).
  const renamePath = ({ entryPath }: { entryPath: string }, _optional = {}) => setDraft({ ...current, entryPath });
  // Opening a saved note replaces the editor. With unsaved edits that would either drop them or
  // re-file them under the clicked note's name, so the draft stays put and the status says why
  // (the safe option; a discard-and-open confirmation is an owner UX call).
  const openNote = ({ entryPath }: { entryPath: string }, _optional = {}) => {
    if (current.text !== (savedText(current.entryPath) ?? "")) {
      setStatus({ pluginId, message: t("Save this note before opening another one.") });
      return;
    }
    setStatus(null);
    setDraft({ pluginId, entryPath, text: savedText(entryPath) ?? "" });
  };
  const save = async () => {
    if (saving.current || !listing || hydrated.current !== pluginId) return;
    saving.current = true;
    const requestGeneration = generation.current;
    setSavingId(pluginId);
    try {
      const response = await write.mutate({ input: { pluginId, entryPath: current.entryPath, text: current.text } });
      if (generation.current !== requestGeneration) return;
      loader.replace({ value: response }); setStatus({ pluginId, message: t("Note saved.") });
    } catch (error) { if (generation.current === requestGeneration) setStatus({ pluginId, message: describeApiError({ e: error, fallback: t("Could not save note.") }) }); }
    finally { saving.current = false; setSavingId(null); }
  };
  // Only a hydrated draft can hold the operator's own edits: before that it is just still empty.
  const dirty = hydrated.current === pluginId && current.text !== (savedText(current.entryPath) ?? "");
  return { t, dirty, listing, entryPath: current.entryPath, text: current.text, renamePath, openNote, setText, save,
    saving: savingId === pluginId, status: memoryStatusMessage({ pluginId, status, error: query.error, listing, t }),
    editorDisabled: savingId === pluginId || !listing || hydrated.current !== pluginId,
    pathInputId: `${fieldId}-path`, notesInputId: `${fieldId}-notes`,
    noteFilesHeadingId: `${fieldId}-note-files`, learnedHeadingId: `${fieldId}-learned`,
    // A pending or failed read is unknown, not empty: only explain a successfully loaded list.
    ...empty };
}
export type AgentPluginMemoryController = ReturnType<typeof useAgentPluginMemory>;

function emptyMemoryMessages({ listing, t }: { listing: PluginMemoryListing | null; t: Translate }): { notesEmptyMessage: string | null; learnedEmptyMessage: string | null } {
  return {
    notesEmptyMessage: listing?.notes.length === 0 ? t("No note files yet. Save a project note to get started.") : null,
    learnedEmptyMessage: listing?.learned.length === 0 ? t("Nothing learned yet. The assistant saves what it verifies here.") : null,
  };
}
