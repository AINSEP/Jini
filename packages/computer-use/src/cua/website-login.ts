/** Recognises a sign-in page in a controlled browser window and fills it from stored credentials. */
import type { ComputerLoginInput, ComputerLoginView, ComputerSnapshot, ComputerTarget, LoginCredentials, LoginFillResult, LoginTarget } from '../contracts.js';
import type { CuaCall } from './mcp-client.js';

const browsers = /(?:^|\s)(?:com\.google\.Chrome|com\.microsoft\.edgemac)(?:\s|$)|(?:chrome|msedge)\.exe$/iu;
const challenge = /\b(?:captcha|turnstile|verify (?:that )?you are human|2fa|mfa|two[ -](?:factor|step)|one[ -]time|verification code|passkey|security key)\b/iu;
const otherForm = /\b(?:chat|compose|comment|new password|change password|reset password|register|sign up|checkout|payment)\b/iu;
const username = /\b(?:username|user name|email|e mail|account|identifier|login)\b/iu;

export type CuaScope = { pid: number; window_id: unknown };
export type CuaLoginPorts = {
  call: CuaCall;
  scope: (target: ComputerTarget, signal: AbortSignal) => Promise<CuaScope>;
  snapshot: (target: ComputerTarget, signal: AbortSignal) => Promise<ComputerSnapshot>;
  input: (name: string, target: ComputerTarget, args: Record<string, unknown>, signal: AbortSignal) => Promise<void>;
};

type Tab = { origin: string; url: string };
type Control = { id: string; role: string };
type Observed = ComputerTarget & { before: Tab; controls: Control[] };
type TabRow = { active?: boolean; url?: string; tab_id?: unknown };

function site(value: unknown) {
  if (typeof value !== 'string' || !URL.canParse(value)) return;
  const url = new URL(value);
  if (url.username || url.password || !['http:', 'https:'].includes(url.protocol)) return;
  return url.origin;
}

async function activeTab(call: CuaCall, requested: CuaScope, signal: AbortSignal): Promise<Tab | undefined> {
  const { data } = await call('get_browser_state', { ...requested, include_screenshot: false }, signal);
  const tabs = Array.isArray(data.tabs) ? data.tabs as TabRow[] : [];
  const active = tabs.filter((tab) => tab.active === true);
  if (data.binding_quality !== 'exact' || data.binding_route !== 'native_cdp_window' || active.length !== 1) return;
  const tab = active[0]!;
  if (tabs.filter(({ url }) => url === tab.url).length !== 1) return;
  const origin = site(tab.url);
  if (!origin || !data.target_id || !tab.tab_id) return;
  return { origin, url: tab.url! };
}

function loginControls(snapshot: ComputerSnapshot): Control[] {
  if (!snapshot.complete || challenge.test(snapshot.title) || otherForm.test(snapshot.title)) return [];
  const web = snapshot.elements.filter((element) => element.web && element.enabled && element.id);
  if (web.some(({ label, description }) => challenge.test(label + ' ' + description))) return [];
  const password = web.filter(({ protected: secure, label, description }) => secure && !otherForm.test(label + ' ' + description));
  if (password.length !== 1) return [];
  return [{ id: password[0]!.id, role: 'password' }, ...web.filter(({ textEntry, label, description }) =>
    textEntry && username.test(label + ' ' + description) && !otherForm.test(label + ' ' + description))
    .map(({ id }) => ({ id, role: 'username' }))];
}

const same = (a: Tab | undefined, b: Tab | undefined) => Boolean(a && b && a.origin === b.origin && a.url === b.url);

function requestedControlsWereSeen(seen: Observed, { usernameElement, passwordElement }: ComputerLoginInput) {
  const matches = (id: string | undefined, role: string) => !id || seen.controls.some((control) => control.id === id && control.role === role);
  return matches(usernameElement, 'username') && matches(passwordElement, 'password');
}

export function bindWebsiteLogin({ call, scope, snapshot, input }: CuaLoginPorts) {
  let observed: Observed | undefined;
  const tabIn = async (target: ComputerTarget, signal: AbortSignal) => activeTab(call, await scope(target, signal), signal);

  async function fill(request: ComputerLoginInput, current: Tab, credentials: LoginCredentials, signal: AbortSignal): Promise<LoginFillResult> {
    const target = { app: request.app, window: request.window };
    const fields = [[request.usernameElement, credentials.username], [request.passwordElement, credentials.password]] as const;
    for (const [id, text] of fields) {
      if (!id) continue;
      if (!same(current, await tabIn(target, signal))) return { status: 'origin_mismatch' };
      if (typeof text !== 'string') return { status: 'unavailable' };
      // Driver validates the window-scoped element token, with no coordinate or clipboard fallback.
      await input('type_text', target, { element_token: id, text }, signal);
    }
    return { status: 'filled' };
  }

  return {
    async loginView(target: ComputerTarget, identity: string, signal: AbortSignal): Promise<ComputerLoginView | undefined> {
      observed = undefined;
      if (!browsers.test(identity)) return;
      const requested = await scope(target, signal);
      const before = await activeTab(call, requested, signal).catch(() => undefined);
      if (!before) return;
      const state = await snapshot(target, signal);
      const controls = loginControls(state);
      if (!controls.length || !same(before, await activeTab(call, requested, signal))) return;
      observed = { ...target, before, controls };
      return { status: 'login_required', site: before.origin, controls, computer: target };
    },
    async loginTarget(request: ComputerLoginInput, signal: AbortSignal): Promise<LoginTarget | undefined> {
      const first = observed;
      if (!first || request.app !== first.app || request.window !== first.window) return;
      if (!requestedControlsWereSeen(first, request)) return;
      const current = await tabIn({ app: request.app, window: request.window }, signal);
      if (!current || !same(current, first.before)) return;
      return { origin: current.origin, fill: async (credentials, lifetime) => {
        if (observed !== first) return { status: 'unavailable' };
        observed = undefined;
        return fill(request, current, credentials, lifetime);
      } };
    },
  };
}
