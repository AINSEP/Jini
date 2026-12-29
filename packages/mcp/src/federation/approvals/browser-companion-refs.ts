import type { RemoteToolResult } from "../ports.js";
import { browserRecord as record, browserSteps } from "./browser-companion-evidence.js";

type Step = ReturnType<typeof browserSteps>[number];
type Fields = ReturnType<typeof record>;
type Target = { name: string; stable: boolean };

const MAX_TABS = 32;
const MAX_REFS = 4096;
const MAX_REPLY_CHARS = 1024 * 1024;
const NAVIGATION_TOOLS = new Set(["browser_navigate", "browser_history"]);
const TAB_INVALIDATED = new Set(["NAVIGATION_CHANGED", "TAB_CLOSED", "NO_ACCESS"]);

const array = (value: unknown): readonly unknown[] => Array.isArray(value) ? value : [];
const validTab = (tabId: unknown): tabId is number => typeof tabId === "number" && Number.isSafeInteger(tabId) && tabId > 0;
const validRef = (ref: unknown): ref is string => typeof ref === "string" && ref.length > 0 && ref.length <= 128;

function replyFields(result: RemoteToolResult): Fields {
  if (result.structuredContent && typeof result.structuredContent === "object") return record(result.structuredContent);
  // Older clients receive the same metadata as a JSON text block.
  const first = record(array(result.content)[0]);
  const text = typeof result.content === "string" ? result.content : first.text;
  if (typeof text !== "string" || text.length > MAX_REPLY_CHARS) return {};
  try {
    return record(JSON.parse(text));
  } catch {
    return {};
  }
}

function* treeRows(tree: unknown): Generator<Fields> {
  const pending = array(tree).slice(0, MAX_REFS * 4).reverse();
  for (let count = 0; pending.length && count < MAX_REFS * 4; count++) {
    const node = record(pending.pop());
    yield node;
    const room = MAX_REFS * 4 - pending.length;
    pending.push(...array(node.children).slice(0, room).reverse());
  }
}

function* targetRows({ name, args }: Step, reply: Fields): Generator<Fields> {
  // Follow protocol fields only. Page text and application data may contain arbitrary JSON.
  switch (name) {
    case "browser_snapshot":
      for (const frame of array(reply.frames)) {
        for (const element of array(record(frame).elements)) yield record(element);
      }
      break;
    case "browser_find":
      for (const match of array(reply.matches)) yield record(match);
      break;
    case "browser_read_page":
      yield* treeRows(reply.tree);
      break;
    case "browser_element": {
      // Element inspection returns the current name for the input ref.
      const element = record(reply.element);
      yield { ...element, ref: element.ref ?? args.ref };
      break;
    }
    case "browser_wait":
      yield reply;
      break;
  }
  for (const control of array(record(reply.changes).controls)) yield record(control);
}

function invalidatesTab({ name, args }: Step, reply: Fields): boolean {
  if (reply.navigated === true || TAB_INVALIDATED.has(String(record(reply.errorDetails).code ?? reply.code))) return true;
  if (NAVIGATION_TOOLS.has(name)) return reply.dispatched === true;
  if (name === "browser_release_tab") return true;
  if (name === "browser_tab") return args.action === "close";
  if (name === "browser_handoff") return reply.status === "waiting_for_user" || reply.status === "ready";
  if (name === "browser_emulate") return args.action === "set" || args.action === "reset";
  return name === "browser_wait" && reply.conditionMet === true && reply.until === "url_changed";
}

/** A bounded cache of target names for one live browser companion connection. */
export class BrowserCompanionReferences {
  private readonly tabs = new Map<number, Map<string, Target>>();

  nameFor(tabId: unknown, ref: unknown): string | undefined {
    return validTab(tabId) && validRef(ref) ? this.tabs.get(tabId)?.get(ref)?.name : undefined;
  }

  /** Records a completed call before returning its reply to the caller. */
  observe(toolName: string, args: Fields, result: RemoteToolResult): void {
    const reply = replyFields(result);
    const steps = browserSteps(toolName, args);
    if (toolName !== "browser_batch") {
      this.observeStep(steps[0]!, reply, result.isError === true);
      return;
    }
    // Each receipt corresponds to the input at the same position, even when a later step failed.
    for (const [index, value] of array(reply.entries).entries()) {
      const step = steps[index];
      const entry = record(value);
      if (step && step.name === entry.name) this.observeStep(step, record(entry.result ?? entry), typeof entry.error === "string");
    }
  }

  private observeStep(step: Step, reply: Fields, error: boolean): void {
    const { name, args } = step;
    if (!error && (name === "select_browser" || name === "switch_browser")) this.tabs.clear();
    const tabId = reply.tabId ?? args.tabId;
    if (validTab(tabId)) this.observeTab(tabId, step, reply, error);
    if (name === "browser_chat_inbox" && !error) this.observeInbox(reply.messages);
  }

  private observeTab(tabId: number, step: Step, reply: Fields, error: boolean): void {
    if (invalidatesTab(step, reply)) this.tabs.delete(tabId);
    const previous = this.tabs.get(tabId);
    if (step.name === "browser_snapshot" && !step.args.cursor && previous) {
      // A new outline expires outline refs. Find, tree and wait refs belong to the document.
      for (const [ref, target] of previous) {
        if (!target.stable) previous.delete(ref);
      }
    }
    if (error) return;
    const targets = previous ?? new Map<string, Target>();
    for (const row of targetRows(step, reply)) this.remember(targets, row, step.name);
    if (targets.size) this.rememberTab(tabId, targets);
  }

  private observeInbox(messages: unknown): void {
    for (const value of array(messages)) {
      const { tabId, element } = record(value);
      if (!validTab(tabId)) continue;
      const targets = this.tabs.get(tabId) ?? new Map<string, Target>();
      this.remember(targets, record(element), "browser_chat_inbox");
      if (targets.size) this.rememberTab(tabId, targets);
    }
  }

  private remember(targets: Map<string, Target>, row: Fields, toolName: string): void {
    const { ref } = row;
    const name = row.label ?? row.name;
    if (!validRef(ref) || typeof name !== "string") return;
    const existing = targets.get(ref);
    // Inspection can refresh a name but does not change the lifetime of its ref.
    const stable = existing?.stable === true || !["browser_snapshot", "browser_element"].includes(toolName);
    targets.delete(ref);
    if (name.trim()) targets.set(ref, { name: name.slice(0, 1000), stable });
    if (targets.size > MAX_REFS) targets.delete(targets.keys().next().value!);
  }

  private rememberTab(tabId: number, targets: Map<string, Target>): void {
    this.tabs.delete(tabId);
    this.tabs.set(tabId, targets);
    if (this.tabs.size > MAX_TABS) this.tabs.delete(this.tabs.keys().next().value!);
  }
}
