import { askPersonalToolApproval, type PersonalToolBinding, type PersonalToolContext, type PersonalToolDecision } from '@jini-ai/core';
import type { Frame } from '@jini-ai/core/contracts/agents/live-chat-session';
import type { PersonalHookCall } from './personal-tool-hook.js';

type Policy = 'never' | 'site' | 'always';
type Step = { tool: string; input: Frame };

function stepPolicy({ tool, input }: Step): Policy {
  if (['read_page', 'get_page_text', 'find', 'tabs_context_mcp', 'tabs_create_mcp', 'tabs_close_mcp',
    'read_console_messages', 'read_network_requests', 'resize_window', 'gif_creator', 'list_connected_browsers',
    'navigate'].includes(tool)) return 'never';
  if (tool === 'form_input') return 'site';
  // Uploads, scripts, shortcuts, browser selection and future tools all need a fresh answer.
  if (tool !== 'computer' || typeof input.action !== 'string') return 'always';
  if (['screenshot', 'scroll', 'scroll_to', 'hover', 'wait', 'zoom'].includes(input.action)) return 'never';
  return ['click', 'left_click', 'right_click', 'double_click', 'triple_click', 'middle_click',
    'type', 'key', 'drag', 'left_click_drag'].includes(input.action) ? 'site' : 'always';
}

function record(value: unknown): Frame {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Frame : {};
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
  return stepPolicy(step) !== 'never' || ['navigate', 'resize_window'].includes(step.tool)
    || (step.tool === 'computer' && ['scroll', 'scroll_to', 'hover'].includes(String(step.input.action)));
}

function trackSite(tabs: Map<unknown, string>, step: Step) {
  const { tool, input: { tabId } } = step;
  if (resetsTabs(tool) || (tabId == null && mayMoveTab(step))) tabs.clear();
  else if (tool === 'tabs_close_mcp' || mayMoveTab(step)) tabs.delete(tabId);
}

// Match a whole extension footer, treating the page-chosen title as a JSON string
// so a title cannot introduce another tab row or replace the address.
const TAB_ROW = /^  • tabId (\d+): ("(?:[^"\\]|\\(?:["\\/bfnrt]|u[\da-fA-F]{4}))*") \(("(?:[^"\\]|\\(?:["\\/bfnrt]|u[\da-fA-F]{4}))*")\)$/u;

function tabContext(content: unknown) {
  const block = Array.isArray(content) ? record(content.at(-1)) : {};
  if (block.type !== 'text' || typeof block.text !== 'string') return;
  const [header, executed = '', list, ...rows] = block.text.split(/\r?\n/);
  if (header !== 'Tab Context:') return;
  const { indent, id } = executedTab(executed);
  if (id === undefined || list !== indent + '- Available tabs:') return;
  const address = addressInRows(rows, id, indent);
  if (address !== undefined) return { tabId: Number(id), origin: originOf(address) };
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

function executedTab(line: string): { indent: string; id: string | undefined } {
  const [, indent = '', id] = /^( {3})?- Executed on tabId: (\d+)$/.exec(line) ?? [];
  return { indent, id: Number.isSafeInteger(Number(id)) ? id : undefined };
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

/** A batch is one indivisible call. Mixed or unknown sites cannot earn a reusable grant. */
export function classifyBrowserCall(tool: string, input: Frame, current: ReadonlyMap<unknown, string> = new Map()) {
  const tabs = new Map(current);
  const sites = new Set<string | undefined>();
  let policy: Policy = 'never';
  for (const step of steps(tool, input)) {
    const next = stepPolicy(step);
    if (next !== 'never') {
      sites.add(tabs.get(step.input.tabId));
      if (policy !== 'always') policy = next;
    }
    trackSite(tabs, step);
  }
  const origin = sites.size === 1 ? [...sites][0] : undefined;
  if (policy === 'site' && !origin) policy = 'always';
  return { policy, origin, tabs };
}

/** The call addressed this tab, or named none, and did not close it. */
function leavesTabOpen(callSteps: readonly Step[], tabId: number) {
  return callSteps.some(step => step.input.tabId == null || step.input.tabId === tabId)
    && !callSteps.some(step => step.tool === 'tabs_close_mcp' && step.input.tabId === tabId);
}

/** Owned by one bound turn, including its delegated calls. */
export class BrowserApprovals {
  private readonly tabs = new Map<unknown, string>();
  private readonly grants = new Set<string>();
  private readonly pending = new Map<string, Promise<PersonalToolDecision>>();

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
      } else if (mayMoveTab(step) || step.tool === 'tabs_close_mcp') {
        this.navigation.set(step.input.tabId, revision);
      }
      trackSite(this.tabs, step);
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
    if (context.origin) this.tabs.set(context.tabId, context.origin);
    else this.tabs.delete(context.tabId);
  }

  /** No later navigation or result has replaced what this call saw of the tab. */
  private resultIsCurrent(pending: { steps: Step[]; revision: number }, tabId: number) {
    return pending.revision >= Math.max(this.navigation.get(tabId) ?? 0, this.lastResult.get(tabId) ?? 0)
      && leavesTabOpen(pending.steps, tabId);
  }

  async decide(call: PersonalHookCall, binding: PersonalToolBinding, context: PersonalToolContext,
    release: (decision: PersonalToolDecision) => void) {
    const callSteps = steps(call.toolName, call.input);
    const { policy, origin } = classifyBrowserCall(call.toolName, call.input, this.tabs);
    const global = callSteps.some(step => step.input.tabId == null || resetsTabs(step.tool));
    const fresh = this.freshness(callSteps, global);
    const changed = { approved: false as const, reason: 'The browser tab changed while awaiting approval. Try the action again.' };
    const finish = (answer: PersonalToolDecision) => {
      // Send the hook response synchronously with the last check, before handling more browser frames.
      if (!fresh()) return release(changed);
      if (answer.approved && !context.signal.aborted) this.track(call.callId, callSteps);
      release(answer);
    };
    if (policy === 'never') return finish({ approved: true });
    const site = policy === 'site' ? origin : undefined;
    // A second call can wait on a site grant, but it still belongs to its own tab.
    while (site && this.pending.has(site)) {
      await this.pending.get(site);
      if (!fresh()) return release(changed);
      if (context.signal.aborted) return finish({ approved: false, reason: 'Browser approval cancelled.' });
    }
    if (site && this.grants.has(site)) return finish({ approved: true });
    await this.request(call, binding, context, { origin, site, fresh, finish });
  }

  private async request({ toolId, ...call }: PersonalHookCall, binding: PersonalToolBinding, context: PersonalToolContext,
    { origin, site, fresh, finish }: { origin: string | undefined; site: string | undefined; fresh: () => boolean;
      finish: (decision: PersonalToolDecision) => void }) {
    let scheduled = false;
    const preapproved = () => {
      scheduled ||= binding.preapproved?.({ executionId: call.callId, toolId, input: call.input }) === true;
      return scheduled;
    };
    const response = askPersonalToolApproval({ port: binding.approval, call: { ...call, browserOrigin: origin ?? null },
      context: { ...context, ...(binding.preapproved ? { preapproved } : {}) } });
    if (site) this.pending.set(site, response);
    const answer = await response;
    if (site) this.pending.delete(site);
    // A scheduled approval covers exactly its call, never the next action on this site.
    if (answer.approved && !scheduled && site && fresh() && !context.signal.aborted) this.grants.add(site);
    finish(answer);
  }
}
