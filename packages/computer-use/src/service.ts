import { z } from 'zod';
import type { ComputerLoginInput, ComputerProviderApp, ComputerUseState } from './contracts.js';
import type { SessionTool } from './dispatch.js';
import type { ComputerUseDriver } from './driver.js';
import { computerLoginTarget } from './login-fill.js';
import { assertRestrictedPatterns, mayGrantComputerApp } from './policy.js';
import type { ComputerProviderEntry, ComputerUsePorts } from './ports.js';
import { appSummary, type ComputerRunScope, type ComputerSession } from './session-state.js';
import { bindComputerCall } from './session.js';
import { computerTools, type ComputerTool } from './tools.js';

const idleStopMs = 5 * 60_000;
const grantSelection = z.array(z.string().min(1).max(128)).min(1).max(12);
const defaultMessages = {
  disabled: 'Enable the computer-use plugin.',
  disabledStop: 'The computer-use plugin was disabled.',
};

export type ComputerUseMessages = typeof defaultMessages;

export type ComputerUseOptions = {
  providers: ComputerProviderEntry[];
  /**
   * Extra patterns for apps that can never be granted, tested against "identity name". A host MUST include
   * one matching itself, or control of the host application could be granted to the AI it hosts.
   */
  restrictedApps?: readonly RegExp[];
  messages?: Partial<ComputerUseMessages>;
  /** Let wait_for poll past a transient protected screen. Defaults to immediate handoff. */
  waitThroughProtectedScreens?: boolean;
  /** Read the authenticated caller's desktop-control preference on each agent operation. */
  allowAgentControl?: (input: { caller: unknown }) => boolean | Promise<boolean>;
};

/** `caller` is handed to `authorize`; `approval` is handed to the clipboard approval control. */
export type ComputerCallContext = {
  caller?: unknown;
  approval?: unknown;
  /** The authenticated chat run, with its lifetime rather than an individual tool call's lifetime. */
  run?: ComputerRunScope;
};

class ComputerUseHost {
  private readonly ports: ComputerUsePorts;
  private readonly providers: ComputerProviderEntry[];
  private readonly restricted: readonly RegExp[];
  private readonly messages: ComputerUseMessages;
  private readonly call: ReturnType<typeof bindComputerCall>;
  private readonly allowAgentControl: ComputerUseOptions["allowAgentControl"];
  private session: ComputerSession | undefined;
  private idle: ReturnType<typeof setTimeout> | undefined;
  private operations = 0;
  private fillingLogin = false;
  private starting: AbortController | undefined;
  private selected: ComputerProviderEntry;
  private appChoices = new Map<string, ComputerProviderApp>();
  private notice: string | null = null;
  private closed = false;

  constructor(ports: ComputerUsePorts, { providers, restrictedApps = [], messages, allowAgentControl, waitThroughProtectedScreens = false }: ComputerUseOptions) {
    assertRestrictedPatterns(restrictedApps);
    this.ports = ports;
    this.providers = providers;
    this.allowAgentControl = allowAgentControl;
    this.restricted = restrictedApps;
    this.messages = { ...defaultMessages, ...messages };
    // A saved choice that no longer exists falls back to the first entry; it never starts a session.
    const saved = ports.settings.load();
    const selected = providers.find(({ id }) => id === saved) ?? providers[0];
    if (!selected) throw new TypeError('Computer use needs at least one provider.');
    this.selected = selected;
    this.call = bindComputerCall({ sessionOf: () => this.session, assertEnabled: () => this.assertEnabled(),
      stop: (message) => this.stop(message), waitThroughProtectedScreens, audit: ports.audit, controls: ports.controls, changed: () => ports.changed() });
  }

  private get enabled() { return !this.closed && this.ports.enabled(); }

  private assertEnabled() {
    if (this.fillingLogin) throw new Error('A private website sign-in is in progress.');
    if (!this.enabled) throw new Error(this.messages.disabled);
  }

  stop(message = 'Computer control stopped.') {
    clearTimeout(this.idle);
    this.starting?.abort();
    this.starting = undefined;
    const former = this.session;
    this.session = undefined;
    if (former) {
      former.controller.abort();
      former.driver.close();
      former.closeBanner?.();
    }
    this.notice = message;
    this.ports.activeChanged(false);
    this.ports.changed();
  }

  private armIdleStop() {
    clearTimeout(this.idle);
    if (this.session && !this.operations && !this.fillingLogin) {
      this.idle = setTimeout(() => this.stop('Computer control stopped after five idle minutes.'), idleStopMs);
      // Only Node timers can be detached from the event loop.
      (this.idle as unknown as { unref?: () => void }).unref?.();
    }
  }

  private mayGrant(app: ComputerProviderApp) {
    return mayGrantComputerApp(app, this.restricted);
  }

  async listApps() {
    this.assertEnabled();
    if (!this.ports.controls || !this.selected.implemented || this.session || this.starting) throw new Error('Desktop app selection is unavailable.');
    const option = this.selected;
    const driver = await this.ports.openProvider(option);
    try {
      const apps = (await driver.listApps(AbortSignal.timeout(8000))).filter((app) => this.mayGrant(app)).slice(0, 150);
      if (option !== this.selected || !this.enabled || this.session || this.starting) throw new Error('Computer Use settings changed. Refresh the app list.');
      this.appChoices = new Map(apps.map((app) => [app.id, app]));
      return apps.map(appSummary);
    } finally { driver.close(); }
  }

  private prepareStart(apps: string[]) {
    this.assertEnabled();
    const { controls } = this.ports;
    if (!controls || !this.selected.implemented || this.session || this.starting) throw new Error('Computer control is unavailable or already active.');
    if (new Set(apps).size !== apps.length || apps.some((id) => !this.appChoices.has(id))) throw new Error('Refresh the app list and select apps to grant.');
    return controls;
  }

  async start(input: string[]) {
    const apps = grantSelection.parse(input);
    const controls = this.prepareStart(apps);
    const controller = new AbortController();
    this.starting = controller;
    let driver: ComputerUseDriver | undefined;
    let dispose: (() => void) | undefined;
    try {
      driver = await this.ports.openProvider(this.selected);
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)]);
      const grants = await this.confirmGrants(driver, apps, signal);
      signal.throwIfAborted();
      dispose = await controls.show({ stop: () => this.stop() });
      signal.throwIfAborted();
      this.assertEnabled();
      this.activate({ controller, driver, closeBanner: dispose, apps: grants, snapshots: new Map() });
    } catch (error) {
      driver?.close();
      dispose?.();
      throw error;
    } finally { if (this.starting === controller) this.starting = undefined; }
  }

  private activate(session: ComputerSession) {
    this.notice = null;
    for (const app of session.apps.values()) this.ports.granted(app.name);
    this.session = session;
    this.appChoices.clear();
    this.armIdleStop();
    this.ports.activeChanged(true);
    this.ports.changed();
  }

  private async confirmGrants(driver: ComputerUseDriver, apps: string[], signal: AbortSignal) {
    const available = new Map((await driver.listApps(signal)).filter((app) => this.mayGrant(app)).map((app) => [app.id, app]));
    return new Map(apps.map((id) => {
      const app = available.get(id);
      if (!app || app.identity !== this.appChoices.get(id)?.identity) throw new Error('A selected app changed. Refresh the app list.');
      return [id, app] as const;
    }));
  }

  configure(id: string) {
    this.assertEnabled();
    const next = this.providers.find((provider) => provider.id === id);
    if (!next) throw new Error('Unknown computer-use provider.');
    if (next === this.selected) return;
    this.ports.settings.save(next.id);
    this.selected = next;
    this.appChoices.clear();
    this.stop('Computer-use provider changed.');
  }

  state(): ComputerUseState {
    return {
      enabled: this.enabled, native: Boolean(this.ports.controls), active: Boolean(this.session), provider: this.selected.id,
      providers: this.providers.map(({ id, label, implemented }) => ({ id, label, implemented })),
      grants: [...(this.session?.apps.values() ?? [])].map(appSummary), notice: this.notice,
      hotkey: this.ports.controls?.hotkey ?? null,
    };
  }

  loginTarget(input: ComputerLoginInput, signal: AbortSignal) {
    return computerLoginTarget({
      session: () => this.session, enabled: () => this.enabled,
      busy: () => this.operations > 0 || this.fillingLogin,
      setFilling: (filling) => { this.fillingLogin = filling; },
      armIdleStop: () => this.armIdleStop(), stop: (notice) => this.stop(notice),
    }, input, signal);
  }

  async run(operation: ComputerTool, input: unknown, signal: AbortSignal, context?: ComputerCallContext) {
    if (operation === 'capabilities') return this.capabilities(input);
    const caller = context?.caller;
    if (caller !== undefined && await this.allowAgentControl?.({ caller }) !== true) {
      throw new Error('Desktop control is turned off in Agent behavior settings.');
    }
    return this.runInSession(operation, input, signal, context);
  }

  private runInSession(operation: SessionTool, input: unknown, signal: AbortSignal, context?: ComputerCallContext) {
    const app = computerTools.list_windows.input.safeParse({ app: (input as { app?: unknown } | null)?.app });
    const granted = app.success ? this.session?.apps.get(app.data.app) : undefined;
    const execute = async () => {
      this.operations++;
      this.armIdleStop();
      try { return await this.call(operation, input, signal, context?.approval, context?.run); }
      finally { this.operations--; this.armIdleStop(); }
    };
    if (!granted || context?.caller === undefined) return execute();
    return this.ports.authorize({ app: granted.name, operation, caller: context.caller }, execute);
  }

  private capabilities(input: unknown) {
    this.assertEnabled();
    computerTools.capabilities.input.parse(input);
    return { provider: this.selected.id, native: Boolean(this.ports.controls), active: Boolean(this.session),
      capabilities: this.session?.driver.capabilities ?? this.selected.capabilities, manualOnly: ['drag', 'propose_handoff'] };
  }

  grantedApp(target?: string) {
    return [...(this.session?.apps.values() ?? [])].find(({ id, name }) => !target || target === id || target === name)?.name;
  }

  /** Call when enablement may have changed. */
  refresh() {
    if ((this.session || this.starting) && !this.enabled) this.stop(this.messages.disabledStop);
  }

  close() {
    this.closed = true;
    this.stop();
  }
}

/** The headless computer-use service: app selection, grants, the control session and its audited calls. */
export function createComputerUseService(ports: ComputerUsePorts, options: ComputerUseOptions) {
  const host = new ComputerUseHost(ports, options);
  return {
    listApps: () => host.listApps(),
    start: (apps: string[]) => host.start(apps),
    stop: (notice?: string) => host.stop(notice),
    configure: (provider: string) => host.configure(provider),
    state: () => host.state(),
    loginTarget: (input: ComputerLoginInput, signal: AbortSignal) => host.loginTarget(input, signal),
    run: (operation: ComputerTool, input: unknown, signal: AbortSignal, context?: ComputerCallContext) =>
      host.run(operation, input, signal, context),
    grantedApp: (target?: string) => host.grantedApp(target),
    refresh: () => host.refresh(),
    close: () => host.close(),
  };
}

export type ComputerUseService = ReturnType<typeof createComputerUseService>;
