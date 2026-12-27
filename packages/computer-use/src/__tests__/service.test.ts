import { afterEach, describe, expect, it, vi } from 'vitest';
import { createComputerUseService } from '../service.js';
import { createFakeComputerDriver, createFakeComputerPorts } from '../testing/index.js';
import { entry, setup, started, window } from './support.js';

afterEach(() => { vi.useRealTimers(); });

describe('granting apps', () => {
  it('records grants and announces an active session', async () => {
    const { service, ports } = await started();
    expect(ports.events).toMatchObject({ granted: ['Notes Editor'], active: [true] });
    expect(service.state()).toMatchObject({ active: true, grants: [{ id: 'editor', name: 'Notes Editor' }], hotkey: 'Ctrl+Escape' });
    expect(service.grantedApp()).toBe('Notes Editor');
    expect(service.grantedApp('editor')).toBe('Notes Editor');
    expect(service.grantedApp('other')).toBeUndefined();
  });

  it('keeps a host-supplied restricted app out of the list', async () => {
    const { service } = setup({ options: { restrictedApps: [/example\.editor/iu] } });
    await expect(service.listApps()).resolves.toEqual([]);
  });

  it('refuses a host-supplied restricted app at start, even if it was offered earlier', async () => {
    const driver = createFakeComputerDriver();
    const { service, ports } = setup({ driver, options: { restrictedApps: [/Host Console/u] } });
    await service.listApps();
    driver.screen.apps[0]!.name = 'Host Console';
    await expect(service.start(['editor'])).rejects.toThrow('A selected app changed.');
    expect(service.state().active).toBe(false);
    expect(ports.events.granted).toEqual([]);
  });

  it('refuses an app whose identity changed between the list and the start', async () => {
    const driver = createFakeComputerDriver();
    const { service } = setup({ driver });
    await service.listApps();
    driver.screen.apps[0]!.identity = 'invalid.example.impostor';
    await expect(service.start(['editor'])).rejects.toThrow('A selected app changed.');
    expect(driver.closed).toBe(2);
  });

  it.each([[[]], [['editor', 'editor']], [['unlisted']], [Array.from({ length: 13 }, (_, index) => `app${index}`)]])(
    'refuses the selection %j', async (selection) => {
      const { service } = setup();
      await service.listApps();
      await expect(service.start(selection)).rejects.toThrow();
      expect(service.state().active).toBe(false);
    });

  it('cannot start without native controls', async () => {
    const { service } = setup({ controls: false });
    await expect(service.listApps()).rejects.toThrow('Desktop app selection is unavailable.');
    expect(service.state()).toMatchObject({ native: false, active: false, hotkey: null });
  });

  it('cannot start while disabled, and uses the host message', async () => {
    const { service, ports } = setup({ options: { messages: { disabled: 'Turn it on.' } } });
    ports.control.enabled = false;
    await expect(service.listApps()).rejects.toThrow('Turn it on.');
  });
});

describe('ending control', () => {
  it('closes the driver and banner when the user stops from the controls', async () => {
    const { service, ports, driver } = await started();
    ports.events.stopFromControls?.();
    expect(service.state()).toMatchObject({ active: false, grants: [], notice: 'Computer control stopped.' });
    expect(ports.events).toMatchObject({ bannersClosed: 1, active: [true, false] });
    expect(driver.closed).toBe(2);
  });

  it('stops after five idle minutes', async () => {
    vi.useFakeTimers();
    const { service } = await started();
    vi.advanceTimersByTime(5 * 60_000 - 1);
    expect(service.state().active).toBe(true);
    vi.advanceTimersByTime(1);
    expect(service.state()).toMatchObject({ active: false, notice: 'Computer control stopped after five idle minutes.' });
  });

  it('stops when the feature is disabled', async () => {
    const { service, ports } = await started();
    service.refresh();
    expect(service.state().active).toBe(true);
    ports.control.enabled = false;
    service.refresh();
    expect(service.state()).toMatchObject({ active: false, notice: 'The computer-use plugin was disabled.' });
  });

  it('cannot be restarted after close', async () => {
    const { service } = await started();
    service.close();
    await expect(service.listApps()).rejects.toThrow('Enable the computer-use plugin.');
  });
});

describe('provider choice', () => {
  // A removed provider may still be the saved one. Falling back must change the selection and nothing else.
  it('falls back from a saved ui-tars choice without starting a session or carrying a grant', () => {
    const { service, ports, driver } = setup({ saved: 'ui-tars' });
    expect(service.state()).toMatchObject({ provider: 'cua', active: false, grants: [], notice: null });
    expect(service.grantedApp()).toBeUndefined();
    expect(ports.events).toMatchObject({ opened: [], granted: [], active: [] });
    expect(ports.control.saved).toBe('ui-tars');
    expect(driver.calls).toEqual([]);
  });

  it('restores a saved provider and ends control when it changes', async () => {
    const other = { ...entry, id: 'other', label: 'Other' };
    const { service, ports } = await started({ saved: 'other', options: { providers: [entry, other] } });
    expect(service.state().provider).toBe('other');
    service.configure('cua');
    expect(ports.control.saved).toBe('cua');
    expect(service.state()).toMatchObject({ active: false, notice: 'Computer-use provider changed.' });
    expect(() => service.configure('nope')).toThrow('Unknown computer-use provider.');
  });

  it('refuses to be built without a provider', () => {
    const ports = createFakeComputerPorts({ driver: createFakeComputerDriver() });
    expect(() => createComputerUseService(ports, { providers: [] })).toThrow(TypeError);
  });
});

describe('authorization and capabilities', () => {
  it('checks the desktop setting for each agent operation and leaves manual access available', async () => {
    let enabled = true;
    const { service, ports, driver, run } = await started({ options: { allowAgentControl: () => enabled } });
    const signal = new AbortController().signal;
    await service.run('snapshot', window, signal, { caller: 'agent' });
    enabled = false;
    const driverCalls = [...driver.calls];
    await expect(service.run('snapshot', window, signal, { caller: 'agent' })).rejects.toThrow('Desktop control is turned off');
    expect(driver.calls).toEqual(driverCalls);
    expect(ports.events.authorized).toEqual([{ app: 'Notes Editor', operation: 'snapshot', caller: 'agent' }]);
    await run('snapshot');
    expect(driver.calls.length).toBeGreaterThan(driverCalls.length);
  });

  it('asks the host only for a caller acting on a granted app', async () => {
    const { service, ports, run } = await started({ options: { allowAgentControl: () => true } });
    const signal = new AbortController().signal;
    await run('snapshot');
    await service.run('list_apps', {}, signal, { caller: 'agent' });
    expect(ports.events.authorized).toEqual([]);
    await service.run('snapshot', window, signal, { caller: 'agent' });
    expect(ports.events.authorized).toEqual([{ app: 'Notes Editor', operation: 'snapshot', caller: 'agent' }]);
  });

  it('reports capabilities without a session, a lock or an audit row', async () => {
    const { run, ports } = setup();
    await expect(run('capabilities', {})).resolves.toMatchObject({ provider: 'cua', active: false, manualOnly: ['drag', 'propose_handoff'] });
    expect(ports.audit.rows).toEqual([]);
  });
});

describe('website sign-in fill', () => {
  it('locks operations out while filling and ends control afterwards', async () => {
    const { service, driver, run } = await started();
    let finish = () => {};
    driver.loginTarget = async () => ({ origin: 'https://example.com',
      fill: () => new Promise((resolve) => { finish = () => resolve({ status: 'filled' }); }) });
    const target = await service.loginTarget(window, new AbortController().signal);
    const filling = target!.fill({ password: 'secret' }, new AbortController().signal);
    await expect(run('snapshot')).rejects.toThrow('A private website sign-in is in progress.');
    finish();
    await expect(filling).resolves.toEqual({ status: 'filled' });
    expect(service.state()).toMatchObject({ active: false, notice: 'Website login entry finished. Continue in the browser.' });
  });

  it('offers nothing for an app without a grant', async () => {
    const { service } = await started();
    await expect(service.loginTarget({ app: 'other', window: 'main' }, new AbortController().signal)).resolves.toBeUndefined();
  });

  it('reports a recognised sign-in page instead of reading it', async () => {
    const context = await started();
    const view = { status: 'login_required' as const, site: 'https://example.com', controls: [], computer: window };
    context.driver.loginView = async () => view;
    context.driver.screen.title = 'Sign in';
    await expect(context.run('snapshot')).resolves.toEqual(view);
    expect(context.service.state().active).toBe(true);
  });
});

describe('chat run ownership', () => {
  it('holds the desktop between calls and releases it when the run ends', async () => {
    const { service, driver } = await started({ options: { allowAgentControl: () => true } });
    const first = new AbortController();
    const second = new AbortController();
    const call = new AbortController();
    const snapshot = (id: string, controller: AbortController, signal = new AbortController().signal) =>
      service.run('snapshot', window, signal, { caller: 'agent', run: { id, signal: controller.signal } });

    await snapshot('first', first, call.signal);
    call.abort();
    const reads = [...driver.calls];
    await expect(snapshot('second', second)).rejects.toThrow('Another chat run holds desktop control.');
    await expect(snapshot('first', second)).rejects.toThrow('Another chat run holds desktop control.');
    await expect(service.run('snapshot', window, new AbortController().signal)).rejects.toThrow('Another chat run holds desktop control.');
    expect(driver.calls).toEqual(reads);
    await expect(snapshot('first', first)).resolves.toMatchObject({ title: 'Field notes' });

    first.abort();
    await expect(snapshot('second', second)).resolves.toMatchObject({ title: 'Field notes' });
    expect(service.state().active).toBe(true);
  });

  it('cancels an in-flight operation at the end of its chat run', async () => {
    const { service, driver } = await started({ options: { allowAgentControl: () => true } });
    const lifetime = new AbortController();
    let enter = () => {};
    let release = () => {};
    const entered = new Promise<void>(resolve => { enter = resolve; });
    const held = new Promise<void>(resolve => { release = resolve; });
    driver.before = ({ method }) => {
      if (method === 'snapshot') {
        enter();
        return held;
      }
    };
    const running = service.run('snapshot', window, new AbortController().signal, {
      caller: 'agent', run: { id: 'first', signal: lifetime.signal },
    });
    await entered;
    lifetime.abort();
    release();
    await expect(running).rejects.toMatchObject({ name: 'AbortError' });
    expect(driver.calls.map(({ method }) => method)).toEqual(['snapshot']);
  });
});
