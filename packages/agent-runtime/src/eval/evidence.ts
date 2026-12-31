import { redactValue, redactSecrets } from "@jini-ai/core/redaction";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import type { EvalScenario } from "./scenario.js";

export interface EvalEvidenceReaders {
  events(runId: string, signal: AbortSignal): Promise<string>;
  persisted(conversationId: string): Promise<unknown>;
  transcript(): Promise<unknown>;
  screenshot(): Promise<Uint8Array | null>;
  errorTexts(): Promise<readonly string[]>;
  pageText(): Promise<string>;
}

export interface EvalEvidenceSink {
  appendError(record: { scenario: string; text: string }): void;
  attach(attachment: { name: string; contentType: string; body: string | Uint8Array }): Promise<void>;
  annotate(annotation: { type: string; description: string }): void;
  copyHostLogs?(): void | Promise<void>;
}

type IncidentIds = (text: string) => Iterable<string>;

function recordIds(s: EvalScenario, incidentIds: IncidentIds, texts: Iterable<string>): void {
  for (const text of texts) for (const id of incidentIds(text)) s.incidents.add(id);
}

export async function recordErrorsShown({
  scenario: s, readers, sink, incidentIds,
}: {
  scenario: EvalScenario;
  readers: Pick<EvalEvidenceReaders, "errorTexts" | "pageText">;
  sink: Pick<EvalEvidenceSink, "appendError">;
  incidentIds: IncidentIds;
}): Promise<void> {
  const texts = new Set(await readers.errorTexts());
  recordIds(s, incidentIds, [await readers.pageText().catch(() => ""), ...texts]);
  for (const text of texts) sink.appendError({ scenario: s.id, text: redactSecrets({ input: text }) });
}

export async function runEvents({
  runId, read,
}: { runId: string; read: EvalEvidenceReaders["events"] }): Promise<string> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(controller.signal.reason);
      }, 5_000);
    });
    // Race the reader as a host bridge can stall before the abort signal reaches transport.
    return (await Promise.race([read(runId, controller.signal), timeout])).slice(0, 2_000_000);
  } catch (error) {
    return `events unavailable: ${String(error)}`;
  } finally {
    clearTimeout(timer);
  }
}

export async function collectIncidents({
  scenario: s, readers, incidentIds,
}: {
  scenario: EvalScenario;
  readers: Pick<EvalEvidenceReaders, "events" | "persisted">;
  incidentIds: IncidentIds;
}): Promise<{ events: Record<string, string>; persisted: Record<string, unknown> }> {
  const events: Record<string, string> = Object.create(null);
  for (const runId of s.runIds) events[runId] = await runEvents({ runId, read: readers.events.bind(readers) });
  const persisted: Record<string, unknown> = Object.create(null);
  for (const id of s.conversationIds) persisted[id] = await readers.persisted(id).catch(() => null);
  recordIds(s, incidentIds, [JSON.stringify(persisted), ...Object.values(events)]);
  return { events, persisted };
}

export async function dumpEvidence({
  scenario: s, readers, sink, incidentIds,
}: {
  scenario: EvalScenario;
  readers: EvalEvidenceReaders;
  sink: EvalEvidenceSink;
  incidentIds: IncidentIds;
}): Promise<void> {
  const transcript = await readers.transcript().catch(() => null);
  const toolAttempts = await s.toolAttempts(s.runIds).catch((error: unknown) => `unavailable: ${String(error)}`);
  const { events, persisted } = await collectIncidents({ scenario: s, readers, incidentIds });
  const body = JSON.stringify(redactValue({ value: {
    scenario: s.id, turns: s.turns, runIds: [...s.runIds], conversationIds: [...s.conversationIds],
    cardsSeen: s.cardsSeen, ...(s.cardIds?.length ? { cardIds: s.cardIds } : {}), incidents: [...s.incidents], transcript, persisted, toolAttempts, runEvents: events,
  } }), null, 2);
  await sink.attach({ name: `${s.id}-transcript.json`, contentType: "application/json", body });
  const screenshot = await readers.screenshot().catch(() => null);
  // Saving the transcript still succeeds when the browser page has closed.
  if (screenshot) await sink.attach({ name: `${s.id}-final.png`, contentType: "image/png", body: screenshot });
  sink.annotate({ type: "incidents", description: [...s.incidents].join(" ") || "none" });
  await sink.copyHostLogs?.();
}

export function check({ sink, description }: { sink: Pick<EvalEvidenceSink, "annotate">; description: string }): void {
  sink.annotate({ type: "saved-state", description });
}

const BINARY_EXTENSION = /\.(db|db-wal|db-shm|sqlite|png|jpe?g|webp|gif|zip)$/;

export function filesContaining({ root, needle }: { root: string; needle: string }, { depth = 6 } = {}): string[] {
  if (depth < 0) return [];
  let names: string[];
  try {
    names = readdirSync(root);
  } catch (error) {
    // A missing root is common before a scenario creates its artifacts.
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  return names.flatMap((name) => scanEntry(root, name, needle, depth));
}

function scanEntry(root: string, name: string, needle: string, depth: number): string[] {
  const file = join(root, name);
  let stat;
  try {
    stat = statSync(file);
  } catch {
    // Files can disappear between enumeration and probing.
    return [];
  }
  if (stat.isDirectory()) {
    if (name === "node_modules" || name === ".git") return [];
    return filesContaining({ root: file, needle }, { depth: depth - 1 });
  }
  if (stat.size >= 2_000_000 || BINARY_EXTENSION.test(name)) return [];
  return readFileSync(file, "utf8").includes(needle) ? [file] : [];
}
