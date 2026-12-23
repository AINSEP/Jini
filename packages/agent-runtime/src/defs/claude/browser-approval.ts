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

function trackSite(tabs: Map<unknown, string>, { tool, input }: Step) {
  if (tool === 'navigate') {
    const origin = originOf(input.url);
    if (origin) tabs.set(input.tabId, origin);
    else tabs.delete(input.tabId);
  } else if (['select_browser', 'switch_browser', 'tabs_close_mcp', 'tabs_create_mcp'].includes(tool)) {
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
  private tabs = new Map<unknown, string>();
  private readonly grants = new Set<string>();
  private readonly pending = new Map<string, Promise<PersonalToolDecision>>();

  async decide(call: PersonalHookCall, binding: PersonalToolBinding, context: PersonalToolContext) {
    const before = this.tabs;
    const { policy, origin, tabs } = classifyBrowserCall(call.toolName, call.input, before);
    if (policy === 'never') {
      this.tabs = tabs;
      return { approved: true as const };
    }
    const site = policy === 'site' ? origin : undefined;
    while (site && this.pending.has(site)) await this.pending.get(site);
    const answer = this.granted(site) ? { approved: true as const }
      : await this.request(call, binding, context, origin, site);
    // A refused batch did not navigate. Concurrent navigation leaves the final site uncertain.
    if (answer.approved && !context.signal.aborted && this.changesTabs(call.toolName)) {
      this.tabs = this.tabs === before ? tabs : new Map();
    }
    return answer;
  }

  private granted(site: string | undefined) {
    return site !== undefined && this.grants.has(site);
  }

  private changesTabs(tool: string) {
    return ['browser_batch', 'select_browser', 'switch_browser'].includes(tool);
  }

  private async request({ toolId, ...call }: PersonalHookCall, binding: PersonalToolBinding, context: PersonalToolContext,
    origin: string | undefined, site: string | undefined) {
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
    if (answer.approved && !scheduled && site && !context.signal.aborted) this.grants.add(site);
    return answer;
  }
}
