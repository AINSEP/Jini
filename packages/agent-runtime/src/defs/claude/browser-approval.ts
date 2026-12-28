import { askPersonalToolApproval, classifyToolCallApproval, type PersonalToolBinding, type PersonalToolContext, type PersonalToolDecision } from '@jini-ai/core';
import type { Frame } from '@jini-ai/core/contracts/agents/live-chat-session';
import { browserActionHints, browserRecord as record, browserTargetLabels } from './browser-targets.js';
import type { PersonalHookCall } from './personal-tool-hook.js';

type Step = { tool: string; input: Frame };

const READ_TOOLS: ReadonlySet<string> = new Set(['read_page', 'get_page_text', 'find', 'tabs_context_mcp',
  'read_console_messages', 'read_network_requests', 'list_connected_browsers', 'shortcuts_list']);
const INSPECT_ACTIONS: ReadonlySet<string> = new Set(['screenshot', 'wait']);

function readStep({ tool, input }: Step): boolean {
  return READ_TOOLS.has(tool) || (tool === 'computer' && INSPECT_ACTIONS.has(String(input.action)));
}

function steps(tool: string, input: Frame): Step[] {
  if (tool !== 'browser_batch') return [{ tool, input }];
  const batch = input.steps ?? input.actions;
  if (!Array.isArray(batch) || !batch.length) return [{ tool, input }];
  return batch.map(value => {
    const step = record(value);
    const args = record([step.input, step.args, step.arguments, step.params, step.tool_input].find(arg => arg != null) ?? step);
    return { tool: String(step.tool ?? step.name ?? step.tool_name), input: { tabId: input.tabId, ...args } };
  });
}

function originOf(url: string) {
  try {
    const hasScheme = /^[a-z][\w+.-]*:/i.test(url) && !/^[^/:]+:\d+(?:[/?#]|$)/.test(url);
    const parsed = new URL(hasScheme ? url : 'https://' + url.replace(/^\/\//, ''));
    if (['https:', 'http:'].includes(parsed.protocol)) return parsed.origin;
  } catch { /* An unrecognized address leaves the destination unknown. */ }
}

const resetsTabs = (tool: string) => ['select_browser', 'switch_browser'].includes(tool);

function mayMoveTab(step: Step) {
  return !readStep(step);
}

// Match a whole extension footer, treating the page-chosen title as a JSON string
// so a title cannot introduce another tab row or replace the address.
const TAB_ROW = /^  • tabId (\d+): ("(?:[^"\\]|\\(?:["\\/bfnrt]|u[\da-fA-F]{4}))*") \(("(?:[^"\\]|\\(?:["\\/bfnrt]|u[\da-fA-F]{4}))*")\)$/u;

function tabContext(content: unknown) {
  const block = Array.isArray(content) ? record(content.at(-1)) : {};
  if (block.type !== 'text' || typeof block.text !== 'string') return;
  const [header, executed, list, ...rows] = block.text.split(/\r?\n/);
  if (header !== 'Tab Context:') return;
  const match = /^( {3})?- Executed on tabId: (\d+)$/.exec(executed ?? '');
  if (!match) return;
  const [, indent = '', id] = match;
  return addressForTab({ rows, list, indent, id: id! });
}

function addressForTab({ rows, list, indent, id }: { rows: string[]; list: string | undefined; indent: string; id: string }) {
  const tabId = Number(id);
  if (!Number.isSafeInteger(tabId) || list !== indent + '- Available tabs:') return;
  const address = addressInRows(rows, id, indent);
  if (address !== undefined) return { tabId, origin: originOf(address) };
}

function parseTabRow(row: string, indent: string) {
  if (!row.startsWith(indent)) return;
  const match = TAB_ROW.exec(row.slice(indent.length));
  if (!match) return;
  try {
    // JSON rejects raw control characters in the page-chosen title.
    JSON.parse(match[2]!);
    return { id: match[1]!, address: JSON.parse(match[3]!) as string };
  } catch { return; }
}

function addressInRows(rows: string[], id: string, indent: string) {
  let address: string | undefined;
  for (const row of rows) {
    const tab = parseTabRow(row, indent);
    if (!tab) return;
    if (tab.id !== id) continue;
    if (address !== undefined) return;
    address = tab.address;
  }
  return address;
}

function matchesResultTab(steps: Step[], tabId: number) {
  return steps.some(step => step.input.tabId == null || step.input.tabId === tabId)
    && !steps.some(step => step.tool === 'tabs_close_mcp' && step.input.tabId === tabId);
}

/** A batch is one call. Once a step may change the page, later references may no longer match it. */
function classifyBrowserCall(
  callSteps: Step[], tabs: ReadonlyMap<unknown, string>, targets: ReadonlyMap<unknown, ReadonlyMap<string, string>>,
) {
  const sites = new Set<string | undefined>();
  const actionHints: string[] = [];
  let readOnly = true;
  const moved = new Set<unknown>();
  for (const step of callSteps) {
    if (readStep(step)) continue;
    const { tabId } = step.input;
    sites.add(tabs.get(tabId));
    // A browser-wide or unidentified change can invalidate references in every later step.
    const stale = moved.has(tabId) || moved.has(undefined);
    actionHints.push(...browserActionHints(step.input, stale ? undefined : targets.get(tabId)));
    moved.add(resetsTabs(step.tool) ? undefined : tabId ?? undefined);
    readOnly = false;
  }
  return { readOnly, actionHints, origin: sites.size === 1 ? [...sites][0] : undefined };
}

/** Owned by one bound turn, including its delegated calls. */
export class BrowserApprovals {
  private readonly tabs = new Map<unknown, string>();
  private readonly targets = new Map<unknown, Map<string, string>>();

  private readonly navigation = new Map<unknown, number>();
  private readonly lastResult = new Map<number, number>();
  private readonly awaiting = new Map<string, { steps: Step[]; revision: number }>();
  private revision = 0;
  private reset = 0;

  private freshness(callSteps: Step[], global: boolean) {
    const revision = this.revision;
    const reset = this.reset;
    const tabs = callSteps.map(({ input: { tabId } }) => ({
      tabId, origin: this.tabs.get(tabId), navigation: this.navigation.get(tabId),
    }));
    return () => reset === this.reset && (!global || revision === this.revision)
      && tabs.every(({ tabId, origin, navigation }) =>
        this.tabs.get(tabId) === origin && this.navigation.get(tabId) === navigation);
  }

  private track(callId: string, callSteps: Step[]) {
    const revision = ++this.revision;
    for (const step of callSteps) {
      if (resetsTabs(step.tool) || (mayMoveTab(step) && step.input.tabId == null)) {
        this.reset = revision;
        this.navigation.clear();
        this.lastResult.clear();
        this.tabs.clear();
        this.targets.clear();
      } else if (mayMoveTab(step)) {
        this.navigation.set(step.input.tabId, revision);
        this.tabs.delete(step.input.tabId);
        this.targets.delete(step.input.tabId);
      }
    }
    this.awaiting.set(callId, { steps: callSteps, revision });
  }

  observe(frame: Frame) {
    if (frame.type !== 'user') return;
    const content = record(frame.message).content;
    if (!Array.isArray(content)) return;
    for (const block of content.map(record)) {
      if (block.type === 'tool_result' && typeof block.tool_use_id === 'string') {
        this.observeResult(block.tool_use_id, block);
      }
    }
  }

  private observeResult(id: string, block: Frame) {
    const pending = this.awaiting.get(id);
    this.awaiting.delete(id);
    if (!pending || block.is_error === true || pending.revision < this.reset) return;
    const context = tabContext(block.content);
    if (!context || !this.resultIsCurrent(pending, context.tabId)) return;
    this.lastResult.set(context.tabId, pending.revision);
    this.storeResult(pending.steps, context, block.content);
  }

  private storeResult(callSteps: Step[], { tabId, origin }: { tabId: number; origin: string | undefined }, content: unknown) {
    // A different destination invalidates any labels from the previous page.
    if (origin !== this.tabs.get(tabId)) this.targets.delete(tabId);
    if (origin) this.tabs.set(tabId, origin);
    else this.tabs.delete(tabId);
    // Only a standalone lookup can bind a text label to the current page.
    const [step] = callSteps;
    if (callSteps.length === 1 && ['find', 'read_page'].includes(step!.tool)) {
      const labels = browserTargetLabels(content);
      const previouslySeen = this.targets.get(tabId) ?? new Map<string, string>();
      this.targets.set(tabId, new Map([...previouslySeen, ...labels]));
    }
  }

  private resultIsCurrent(pending: { steps: Step[]; revision: number }, tabId: number) {
    return pending.revision >= Math.max(this.navigation.get(tabId) ?? 0, this.lastResult.get(tabId) ?? 0)
      && matchesResultTab(pending.steps, tabId);
  }

  async decide(call: PersonalHookCall, binding: PersonalToolBinding, context: PersonalToolContext,
    release: (decision: PersonalToolDecision) => void) {
    const callSteps = steps(call.toolName, call.input);
    const browser = classifyBrowserCall(callSteps, this.tabs, this.targets);
    if (call.toolName === 'browser_batch') browser.actionHints.push(...browserActionHints(call.input, undefined));
    const global = callSteps.some(step => step.input.tabId == null || resetsTabs(step.tool));
    const fresh = this.freshness(callSteps, global);
    const { toolId: _toolId, ...details } = call;
    // Read-only calls still populate the current tab and reference map without asking the host.
    const directRead = browser.readOnly && browser.actionHints.length === 0 &&
      classifyToolCallApproval({ toolName: call.toolName, args: call.input, effect: 'read', browser: {} }).confirmation === 'none';
    const answer = directRead ? { approved: true as const } : await askPersonalToolApproval({
      port: binding.approval, call: { ...details, browserOrigin: browser.origin ?? null, browserAction: { readOnly: browser.readOnly, actionHints: browser.actionHints } }, context,
    });
    // Send the hook response synchronously with the last check, before handling more browser frames.
    if (!fresh()) return release({ approved: false, reason: 'The browser tab changed while awaiting approval. Try the action again.' });
    if (answer.approved && !context.signal.aborted) this.track(call.callId, callSteps);
    release(answer);
  }
}
