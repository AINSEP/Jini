import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { rebaseDraft } from "../../../core/rebase-draft.js";

import type { EmailApi, MailDnsStatus } from "../email-api.types.js";
import { errorMessage, useLoad, type LoadView, type EmailLoadApiError } from "./email-load.hooks.js";

/**
 * @file Sender & DNS tab state. The sender is two ordinary settings (`core.mail.senderName`,
 * `core.mail.senderEmail`, `features/settings/mail-sender.ts`) saved with the settings API; the
 * next email uses them. DNS is `GET …/mail-dns` on open and `POST …/mail-dns/verify` for
 * **Check again** — neither changes DNS.
 */

interface SenderValues {
  name: string;
  email: string;
}

type SaveState = "idle" | "saving" | "saved" | { error: string };

export interface EmailSenderController {
  sender: LoadView<SenderValues>;
  draft: SenderValues;
  setDraft: (next: Partial<SenderValues>) => void;
  dirty: boolean;
  save: () => Promise<void>;
  saveState: SaveState;
  dns: LoadView<MailDnsStatus>;
  checking: boolean;
  checkError: string | null;
  checkAgain: () => Promise<void>;
  /** Re-reads the sender or the DNS status after a failed load. */
  reloadSender?: (() => void) | undefined;
  reloadDns?: (() => void) | undefined;
}

/** One run of address characters: no whitespace, `@`, brackets, quotes or list separators. */
const ADDRESS_CHARS = /^[^\s@<>()[\]",;:\\]+$/;

/** A plain address or blank (blank = not configured). The character checks avoid regex backtracking. */
export function isValidSenderEmail({ value }: { value: string }, _options = {}): boolean {
  const trimmed = value.trim();
  if (trimmed === "") return true;
  const at = trimmed.indexOf("@");
  if (at === -1) return false;
  const local = trimmed.slice(0, at);
  const domain = trimmed.slice(at + 1);
  if (!ADDRESS_CHARS.test(local) || !ADDRESS_CHARS.test(domain)) return false;
  const dot = domain.indexOf(".", 1);
  return dot !== -1 && dot < domain.length - 1;
}

/** The sender from the effective-settings rows; anything non-string reads as blank. Pure. */
export function readSenderRows(rows: readonly { key: string; value: unknown }[]): SenderValues {
  const value = ({ key }: { key: string }, _options = {}) => {
    const found = rows.find((row) => row.key === key)?.value;
    return typeof found === "string" ? found : "";
  };
  return { name: value({ key: "senderName" }), email: value({ key: "senderEmail" }) };
}

function sameSender(a: SenderValues, b: SenderValues): boolean {
  return a.name === b.name && a.email === b.email;
}

/** The form fields and the setting each one is stored in, in the order a save writes them. */
const SENDER_SETTINGS = [["name", "senderName"], ["email", "senderEmail"]] as const;

/** Writes the changed settings one by one. `stored` is what the server holds afterwards, and `sent` the
 * draft text those values came from, so a field whose write failed still counts as unsaved. */
async function writeSender({ api, saved, draft }: { api: Pick<EmailApi, "saveSender">; saved: SenderValues; draft: SenderValues }): Promise<{ stored: SenderValues; sent: SenderValues; failure?: { error: unknown } }> {
  const stored = { ...saved };
  const sent = { ...saved };
  for (const [field, key] of SENDER_SETTINGS) {
    const value = draft[field].trim();
    try {
      if (value !== saved[field]) await api.saveSender({ key, value });
    } catch (error) {
      return { stored, sent, failure: { error } };
    }
    stored[field] = value;
    sent[field] = draft[field];
  }
  return { stored, sent };
}

/**
 * @param required.api - the Email API port; a fake in tests.
 * @param optional.onChanged - called after a save so the page's status re-reads.
 */
export function useEmailSender(required: { api: Pick<EmailApi, "readSender" | "saveSender" | "readDns" | "verifyDns">; ApiError: EmailLoadApiError }, optional: { onChanged?: () => void } = {}): EmailSenderController {
  const { api, ApiError } = required;
  const { onChanged } = optional;
  const loadSender = useCallback(async () => readSenderRows((await api.readSender()).data), [api]);
  const { view: sender, setData: setSender, reload: reloadSender } = useLoad({ ApiError, load: loadSender });
  const loadDns = useCallback(() => api.readDns(), [api]);
  const { view: dns, setData: setDns, reload: reloadDns } = useLoad({ ApiError, load: loadDns });
  const [draft, setDraftState] = useState<SenderValues>({ name: "", email: "" });
  const [saveState, setSaveState] = useState<SaveState>("idle");
  const [checking, setChecking] = useState(false);
  const [checkError, setCheckError] = useState<string | null>(null);

  const saved = sender.kind === "loaded" ? sender.data : null;
  // The text the current `saved` values came from. The draft follows `saved` only where it still holds that text.
  const basis = useRef<SenderValues | null>(null);
  const latestDraft = useRef(draft);
  const saveRunning = useRef(false);
  const replaceDraft = useCallback((next: SenderValues) => { latestDraft.current = next; setDraftState(next); }, []);
  useEffect(() => {
    if (!saved) return;
    const current = latestDraft.current;
    replaceDraft(rebaseDraft({ current, sent: basis.current ?? current, saved }));
    basis.current = saved;
  }, [saved, replaceDraft]);
  const dirty = saved !== null && (draft.name.trim() !== saved.name || draft.email.trim() !== saved.email);

  const setDraft = useCallback((next: Partial<SenderValues>) => {
    replaceDraft({ ...latestDraft.current, ...next });
    setSaveState((state) => (state === "saving" ? state : "idle"));
  }, [replaceDraft]);

  const save = useCallback(async () => {
    if (!saved || saveRunning.current) return;
    if (!isValidSenderEmail({ value: draft.email })) {
      setSaveState({ error: "Enter one email address, like hello@example.com." });
      return;
    }
    saveRunning.current = true;
    setSaveState("saving");
    const { stored, sent, failure } = await writeSender({ api, saved, draft });
    saveRunning.current = false;
    if (failure) setSaveState({ error: errorMessage({ error: failure.error, ApiError }) });
    else setSaveState(sameSender(latestDraft.current, draft) ? "saved" : "idle");
    // A refused first write changed nothing on the server, so there is nothing to show or re-read.
    if (failure && sameSender(stored, saved)) return;
    basis.current = sent;
    setSender(stored);
    reloadDns();
    onChanged?.();
  }, [api, ApiError, draft, saved, setSender, reloadDns, onChanged]);

  const checkAgain = useCallback(async () => {
    setChecking(true);
    setCheckError(null);
    try {
      setDns(await api.verifyDns());
    } catch (error) {
      setCheckError(errorMessage({ error, ApiError }));
    } finally {
      setChecking(false);
    }
  }, [api, setDns]);

  return useMemo(() => ({ sender, draft, setDraft, dirty, save, saveState, dns, checking, checkError, checkAgain, reloadSender, reloadDns }),
    [reloadSender, reloadDns, sender, draft, setDraft, dirty, save, saveState, dns, checking, checkError, checkAgain]);
}

