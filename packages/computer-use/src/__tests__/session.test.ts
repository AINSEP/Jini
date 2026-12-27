import { describe, expect, it, vi } from 'vitest';
import { ComputerUseRefusal } from '../errors.js';
import { createFakeComputerDriver, fakeElement, fakeCapabilities } from '../testing/index.js';
import { setup, started, statuses, window } from './support.js';

const draft = { ...window, element: 'draft' };
const read = async (context: Awaited<ReturnType<typeof started>>) => {
  await context.run('snapshot');
  context.driver.calls.length = 0;
};

describe('a call without a session', () => {
  it('is refused as human-required and audited without capturing anything', async () => {
    const { run, ports, driver } = setup({ controls: false });
    const failure = await run('click', draft).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(ComputerUseRefusal);
    expect(failure).toMatchObject({ code: 'HUMAN_REQUIRED', message: 'A person must start computer control in the app before this tool can run.' });
    expect(ports.audit.rows).toMatchObject([{ operation: 'click', app: '', status: 'refused', thumbnail: null }]);
    expect(driver.calls).toEqual([]);
  });
});

describe('input on a granted window', () => {
  it('sends one tagged action with the fresh element id and records a thumbnail', async () => {
    const context = await started();
    await read(context);
    await expect(context.run('type', { ...draft, text: 'hello' })).resolves.toEqual({ status: 'performed' });
    expect(context.driver.actions()).toEqual([{ kind: 'type', target: { kind: 'element', id: 'draft' }, text: 'hello' }]);
    expect(context.ports.audit.rows.at(-1)).toMatchObject({ app: 'Notes Editor', status: 'completed', thumbnail: 'data:image/png;base64,aGVsbG8=' });
  });

  it.each([
    ['click', { ...window, element: 'row' }, { kind: 'click', target: { kind: 'element', id: 'row' } }],
    ['double_click', draft, { kind: 'double_click', target: { kind: 'element', id: 'draft' } }],
    ['key', { ...draft, key: 'home' }, { kind: 'key', target: { kind: 'element', id: 'draft' }, key: 'home' }],
    ['scroll', { ...window, element: 'list', direction: 'down', amount: 2 },
      { kind: 'scroll', target: { kind: 'element', id: 'list' }, direction: 'down', amount: 2 }],
  ] as const)('maps %s to its action', async (operation, input, action) => {
    const context = await started();
    await read(context);
    await context.run(operation, input);
    expect(context.driver.actions()).toEqual([action]);
  });

  it('needs a snapshot first, and spends it on one action', async () => {
    const context = await started();
    await expect(context.run('type', { ...draft, text: 'a' })).rejects.toThrow('The target changed.');
    await read(context);
    await context.run('type', { ...draft, text: 'a' });
    await expect(context.run('type', { ...draft, text: 'b' })).rejects.toThrow('The target changed.');
    expect(context.driver.actions()).toHaveLength(1);
  });

  it.each([
    ['the label', (screen: ReturnType<typeof createFakeComputerDriver>['screen']) => { screen.elements[0]!.label = 'Other'; }],
    ['the order', (screen: ReturnType<typeof createFakeComputerDriver>['screen']) => { screen.elements.reverse(); }],
    ['the title', (screen: ReturnType<typeof createFakeComputerDriver>['screen']) => { screen.title = 'Another file'; }],
  ])('refuses when %s changed since the snapshot', async (_what, change) => {
    const context = await started();
    await read(context);
    change(context.driver.screen);
    await expect(context.run('type', { ...draft, text: 'a' })).rejects.toThrow('The target changed.');
    expect(context.driver.actions()).toEqual([]);
  });

  it('stops the session when the control cannot be shown to be safe', async () => {
    const context = await started();
    await read(context);
    await expect(context.run('double_click', { ...window, element: 'toggle' })).rejects.toThrow('could not establish that this control is safe');
    expect(context.service.state()).toMatchObject({ active: false });
    expect(statuses(context.ports).at(-1)).toEqual(['double_click', 'handoff']);
    expect(context.driver.actions()).toEqual([]);
  });

  it('sends no input when the thumbnail cannot be captured', async () => {
    const context = await started();
    await read(context);
    context.driver.before = ({ method }) => { if (method === 'screenshot') throw new Error('no capture'); };
    await expect(context.run('type', { ...draft, text: 'a' })).rejects.toThrow('no capture');
    expect(context.driver.actions()).toEqual([]);
    expect(statuses(context.ports).at(-1)).toEqual(['type', 'refused']);
  });

  it('still returns a snapshot when the thumbnail cannot be captured', async () => {
    const context = await started();
    context.driver.before = ({ method }) => { if (method === 'screenshot') throw new Error('no capture'); };
    await expect(context.run('snapshot')).resolves.toMatchObject({ complete: true });
    expect(context.ports.audit.rows.at(-1)).toMatchObject({ status: 'completed', thumbnail: null });
  });

  it('stops the session when input was sent but could not be verified', async () => {
    const context = await started();
    await read(context);
    context.driver.before = ({ method }) => { if (method === 'act') throw new Error('unverifiable'); };
    await expect(context.run('type', { ...draft, text: 'a' })).rejects.toThrow('unverifiable');
    expect(statuses(context.ports).at(-1)).toEqual(['type', 'unverified']);
    expect(context.service.state()).toMatchObject({ active: false, notice: 'The last input could not be verified. Check the target app before starting again.' });
    expect(context.driver.closed).toBeGreaterThan(0);
  });
});

describe('protected screens and handoffs', () => {
  it('hands off and ends control on a protected screen', async () => {
    const context = await started();
    context.driver.screen.title = 'Sign in';
    await expect(context.run('snapshot')).rejects.toThrow('A protected screen was detected. Computer control has stopped.');
    expect(context.service.state().active).toBe(false);
    expect(statuses(context.ports).at(-1)).toEqual(['snapshot', 'handoff']);
  });

  it('hides the title of a protected window in the window list', async () => {
    const context = await started();
    context.driver.screen.windows = [{ id: 'main', title: 'Enter password' }];
    await expect(context.run('list_windows', { app: 'editor' })).resolves.toEqual({ windows: [{ id: 'main', title: 'Protected window' }] });
  });

  it.each(['screenshot', 'focus_app', 'read_clipboard'] as const)('hands off %s on an incomplete tree', async (operation) => {
    const context = await started();
    context.driver.screen.complete = false;
    await expect(context.run(operation)).rejects.toThrow('The accessibility snapshot is incomplete.');
    expect(context.service.state().active).toBe(false);
  });

  it('asks the user to perform a drag, even when the driver cannot drag', async () => {
    const driver = createFakeComputerDriver({ capabilities: { ...fakeCapabilities, drag: false } });
    const context = await started({ driver });
    await expect(context.run('drag', { ...window, from: { x: 1, y: 2 }, to: { x: 3, y: 4 } })).rejects.toThrow('Perform the drag manually.');
    expect(driver.actions()).toEqual([]);
  });

  it('ends control when the model proposes a handoff', async () => {
    const context = await started();
    await expect(context.run('propose_handoff', { ...window, reason: 'sign-in' })).rejects.toThrow('Finish this step manually (sign-in).');
    expect(context.service.state().active).toBe(false);
  });
});

describe('capabilities, grants and concurrency', () => {
  it('refuses an operation the driver does not support', async () => {
    const context = await started({ driver: createFakeComputerDriver({ capabilities: { ...fakeCapabilities, waitFor: false } }) });
    await expect(context.run('wait_for', { ...window, label: 'x', timeoutMs: 250 })).rejects.toThrow('does not support this operation');
    expect(context.driver.calls).toEqual([]);
  });

  it('refuses an app without a grant', async () => {
    const context = await started();
    await expect(context.run('snapshot', { app: 'other', window: 'main' })).rejects.toThrow('no grant');
    expect(context.driver.calls).toEqual([]);
  });

  it('lists only granted apps that are still running', async () => {
    const context = await started();
    await expect(context.run('list_apps', {})).resolves.toEqual({ apps: [{ id: 'editor', name: 'Notes Editor' }] });
    context.driver.screen.apps = [];
    await expect(context.run('list_apps', {})).resolves.toEqual({ apps: [] });
  });

  it('allows one operation at a time and stops an in-flight one', async () => {
    const context = await started();
    let release = () => {};
    context.driver.before = () => new Promise<void>((resolve) => { release = resolve; });
    const first = context.run('snapshot');
    await vi.waitFor(() => expect(context.driver.calls).toHaveLength(1));
    await expect(context.run('snapshot')).rejects.toThrow('already in progress');
    context.service.stop();
    release();
    await expect(first).rejects.toThrow();
    expect(statuses(context.ports)).toEqual([['snapshot', 'refused'], ['snapshot', 'refused']]);
  });
});

describe('clipboard', () => {
  it('reads it only after approval, passing the caller context through', async () => {
    const context = await started();
    await expect(context.service.run('read_clipboard', window, new AbortController().signal, { approval: 'chat' }))
      .resolves.toEqual({ text: 'Meet at the blue shelter' });
    expect(context.ports.events.approvals).toEqual(['chat']);
  });

  it('refuses when approval is declined', async () => {
    const context = await started();
    context.ports.control.approveClipboard = false;
    await expect(context.run('read_clipboard')).rejects.toThrow('Clipboard access was declined.');
    expect(context.driver.calls.map(({ method }) => method)).toEqual(['snapshot']);
  });

  it('re-checks the screen after approval', async () => {
    const context = await started();
    let reads = 0;
    context.driver.before = ({ method }) => { if (method === 'snapshot' && ++reads === 2) context.driver.screen.title = 'Password'; };
    await expect(context.run('read_clipboard')).rejects.toThrow('A protected screen was detected.');
    expect(context.driver.calls.map(({ method }) => method)).not.toContain('readClipboard');
  });
});

describe('screenshot and focus', () => {
  it('returns the capture as image content', async () => {
    const context = await started();
    await expect(context.run('screenshot')).resolves.toEqual({ content: [{ type: 'image', mimeType: 'image/png', data: 'aGVsbG8=' }] });
  });

  it('focuses the window', async () => {
    const context = await started();
    await expect(context.run('focus_app')).resolves.toEqual({ status: 'focused' });
  });
});

describe('wait_for', () => {
  const wait = { ...window, label: 'ready', timeoutMs: 1000 };

  it('polls until the label appears', async () => {
    const context = await started();
    let reads = 0;
    context.driver.before = ({ method }) => {
      if (method === 'snapshot' && ++reads === 3) context.driver.screen.elements.push(fakeElement('new', 'AXRow', 'Export Ready'));
    };
    await expect(context.run('wait_for', wait)).resolves.toMatchObject({ complete: true });
    expect(reads).toBe(3);
  });

  it('times out with a clear message', async () => {
    const context = await started();
    await expect(context.run('wait_for', { ...wait, timeoutMs: 250 })).rejects.toThrow('Timed out waiting for the accessibility label.');
  });

  it('hands off when the awaited screen is protected', async () => {
    const context = await started();
    let reads = 0;
    context.driver.before = ({ method }) => {
      if (method === 'snapshot' && ++reads === 2) context.driver.screen.elements.push(fakeElement('new', 'AXStaticText', 'Ready to pay'));
    };
    await expect(context.run('wait_for', wait)).rejects.toThrow('A protected screen was detected.');
  });

  it('waits for a safe match when the host allows transient protected screens', async () => {
    const context = await started({ options: { waitThroughProtectedScreens: true } });
    let reads = 0;
    context.driver.before = ({ method }) => {
      if (method === 'snapshot') {
        // The shared label on the protected poll must never be returned.
        context.driver.screen.title = ++reads === 2 ? 'Sign in' : 'Field notes';
        context.driver.screen.elements = [fakeElement('row', 'AXRow', 'Export Ready')];
      }
    };
    await expect(context.run('wait_for', wait)).resolves.toMatchObject({ title: 'Field notes' });
    expect(context.service.state().active).toBe(true);
    expect(context.driver.calls.map(({ method }) => method)).toEqual(['snapshot', 'snapshot', 'snapshot', 'screenshot']);
  });

  it('hands off at the timeout if the screen stays protected', async () => {
    const context = await started({ options: { waitThroughProtectedScreens: true } });
    let reads = 0;
    context.driver.before = ({ method }) => {
      if (method === 'snapshot' && ++reads >= 2) context.driver.screen.title = 'Sign in';
    };
    await expect(context.run('wait_for', { ...wait, timeoutMs: 250 })).rejects.toThrow('A protected screen was detected.');
    expect(context.service.state().active).toBe(false);
    expect(context.driver.calls.map(({ method }) => method)).not.toContain('screenshot');
  });

  it('stops polling as soon as a protected screen appears, label or not', async () => {
    const context = await started();
    let reads = 0;
    context.driver.before = ({ method }) => { if (method === 'snapshot' && ++reads === 2) context.driver.screen.title = 'Sign in'; };
    await expect(context.run('wait_for', wait)).rejects.toThrow('A protected screen was detected.');
    expect(reads).toBe(2);
    expect(context.service.state().active).toBe(false);
    expect(statuses(context.ports).at(-1)).toEqual(['wait_for', 'handoff']);
  });
});
