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
  if (['screenshot', 'scroll', 'hover', 'wait', 'zoom'].includes(input.action)) return 'never';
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

function originOf(url: unknown) {
  if (typeof url !== 'string') return;
  try {
    const parsed = new URL(url);
    if (['https:', 'http:'].includes(parsed.protocol)) return parsed.origin;
  } catch { /* Relative and history navigation leave the destination unknown. */ }
}

const resetsTabs = (tool: string) => ['select_browser', 'switch_browser', 'tabs_close_mcp', 'tabs_create_mcp'].includes(tool);

function trackSite(tabs: Map<unknown, string>, { tool, input }: Step) {
  if (tool === 'navigate') {
    if (input.tabId == null) tabs.clear();
    const origin = originOf(input.url);
    if (origin) tabs.set(input.tabId, origin);
    else tabs.delete(input.tabId);
  } else if (resetsTabs(tool)) {
    tabs.clear();
  }
}

/** A batch is one indivisible call. Mixed or unknown sites cannot earn a reusable grant. */
export function classifyBrowserCall(tool: string, input: Frame, current: ReadonlyMap<unknown, string> = new Map()) {
  const tabs = new Map(current);
  const sites = new Set<string | undefined>();
  let policy: Policy = 'never';
  for (const step of steps(tool, input)) {
    trackSite(tabs, step);
    const next = stepPolicy(step);
    if (next === 'never') continue;
    sites.add(tabs.get(step.input.tabId));
    if (policy !== 'always') policy = next;
  }
  const origin = sites.size === 1 ? [...sites][0] : undefined;
  if (policy === 'site' && !origin) policy = 'always';
  return { policy, origin, tabs };
}

/** Owned by one bound turn, including its delegated calls. */
export class BrowserApprovals {
  private readonly tabs = new Map<unknown, string>();
  private readonly grants = new Set<string>();
  private readonly pending = new Map<string, Promise<PersonalToolDecision>>();

  private readonly navigation = new Map<unknown, number>();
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

  private track(callSteps: Step[]) {
    for (const step of callSteps) {
      if (resetsTabs(step.tool) || (step.tool === 'navigate' && step.input.tabId == null)) {
        this.reset = ++this.revision;
        this.navigation.clear();
      } else if (step.tool === 'navigate') {
        this.navigation.set(step.input.tabId, ++this.revision);
      }
      trackSite(this.tabs, step);
    }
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
      if (answer.approved && !context.signal.aborted) this.track(callSteps);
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
