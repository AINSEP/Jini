import { screen, waitFor } from '@testing-library/react';
import { StrictMode } from 'react';
import { fakeChatSurfaces, renderWithChatSurfaces } from '../../__tests__/fake-chat-surfaces.js';
import { hostChatSurfaces } from '../../__tests__/host-chat-surfaces.js';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { createLabCatalog } from '@jini-ai/protocol/a2ui';
import { A2uiSurfaceCard } from '../A2uiSurfaceCard.js';

// A package test supplies its own clock port; the system clock lives in the platform package.
const testClock = { nowMs: () => Date.now() };

const CATALOG_ID = createLabCatalog({}).catalogId;

/** Wire components are flat: `{id, component, ...props}` — never `{id, component, props: {...}}`. That nested shape only exists in the interpreter's own internal `ComponentInstance` representation (see `interpreter.ts`'s `applyComponentsList`), not on the wire. */
function createSurfaceMessage(surfaceId: string, components: unknown[]) {
  return { version: 'v1.0', createSurface: { surfaceId, catalogId: CATALOG_ID, components } };
}

describe('A2uiSurfaceCard', () => {
  it('shows a waiting notice before any root component has arrived', () => {
    renderWithChatSurfaces(<A2uiSurfaceCard name="a2ui" clock={testClock} events={[]} runStreaming runSucceeded={false} runId="run-1" />);
    expect(screen.getByText('Waiting for the agent to send a root component…')).toBeInTheDocument();
  });

  it('renders a Text/Column tree once createSurface delivers a root component', () => {
    const events = [
      createSurfaceMessage('s1', [
        { id: 'root', component: 'Column', children: ['t1'] },
        { id: 't1', component: 'Text', text: 'Hello from A2UI' },
      ]),
    ];
    renderWithChatSurfaces(<A2uiSurfaceCard name="a2ui" clock={testClock} events={events} runStreaming runSucceeded={false} runId="run-1" />);
    expect(screen.getByText('Hello from A2UI')).toBeInTheDocument();
    expect(document.querySelector('.a2ui-column')).not.toBeNull();
  });

  it('lays out a nested row and column with catalog alignment and distribution in a narrow pane', () => {
    const events = [createSurfaceMessage('s1', [
      { id: 'root', component: 'Column', children: ['row'], align: 'end', justify: 'center' },
      { id: 'row', component: 'Row', children: ['first', 'second'], align: 'center', justify: 'spaceBetween' },
      { id: 'first', component: 'Text', text: 'First' },
      { id: 'second', component: 'Text', text: 'Second' },
    ])];
    const { container } = renderWithChatSurfaces(<div style={{ width: 240 }}>
      <A2uiSurfaceCard name="a2ui" clock={testClock} events={events} runStreaming={false} runSucceeded runId="run-1" />
    </div>);
    expect(container.querySelector('.a2ui-column')).toHaveStyle({
      display: 'flex', flexDirection: 'column', alignItems: 'flex-end', justifyContent: 'center',
    });
    expect(container.querySelector('.a2ui-row')).toHaveStyle({
      display: 'flex', flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    });
    expect(screen.getByText('First').parentElement).toBe(screen.getByText('Second').parentElement);
  });

  it('loads an admitted image only after the host approves its resolved URL', () => {
    const host = fakeChatSurfaces();
    const allowImageUrl = vi.fn(({ url }: { url: string }) => url.startsWith('https://assets.example/'));
    const surfaces = { ...host, a2ui: { ...host.a2ui, allowImageUrl } };
    const events = [createSurfaceMessage('s1', [
      { id: 'root', component: 'Row', children: ['safe', 'unsafe'] },
      { id: 'safe', component: 'Image', url: { path: '/image' }, description: 'Plan chart', fit: 'scaleDown' },
      { id: 'unsafe', component: 'Image', url: 'https://other.example/image.png', description: 'Untrusted image' },
    ]), {
      version: 'v1.0',
      updateDataModel: { surfaceId: 's1', value: { image: 'https://assets.example/chart.png' } },
    }];
    renderWithChatSurfaces(<A2uiSurfaceCard name="a2ui" clock={testClock} events={events}
      runStreaming={false} runSucceeded runId="run-1" />, { surfaces });
    const image = screen.getByRole('img', { name: 'Plan chart' });
    expect(image).toHaveAttribute('src', 'https://assets.example/chart.png');
    expect(image).toHaveStyle({ objectFit: 'scale-down' });
    expect(allowImageUrl).toHaveBeenCalledWith({ surfaceId: 's1', url: 'https://assets.example/chart.png' });
    expect(screen.getAllByRole('img')).toEqual([image]);
    expect(screen.getByText('Image unavailable')).toBeInTheDocument();
  });

  it('does not load an image when the host has no URL policy', () => {
    const events = [createSurfaceMessage('s1', [
      { id: 'root', component: 'Image', url: 'https://assets.example/chart.png' },
    ])];
    renderWithChatSurfaces(<A2uiSurfaceCard name="a2ui" clock={testClock} events={events}
      runStreaming={false} runSucceeded runId="run-1" />);
    expect(screen.queryByRole('img')).toBeNull();
    expect(screen.getByText('Image unavailable')).toBeInTheDocument();
  });

  it('accounts for the renderer or fallback of every component in the basic catalog', () => {
    const fixtures: Record<string, { props: Record<string, unknown>; selector: string }> = {
      Text: { props: { text: 'hello' }, selector: 'span.a2ui-text' },
      Image: { props: { url: '/image.png' }, selector: '[data-a2ui-status="image-refused"]' },
      Row: { props: { children: [] }, selector: '.a2ui-row' },
      Column: { props: { children: [] }, selector: '.a2ui-column' },
      Card: { props: { child: 'label' }, selector: '.a2ui-card' },
      Button: { props: { child: 'label', action: { event: { name: 'click' } } }, selector: 'button.a2ui-button' },
      TextField: { props: { label: 'Amount', variant: 'number' }, selector: 'input[type="number"]' },
      Icon: { props: { name: 'add' }, selector: '' },
      Video: { props: { url: '/video.mp4' }, selector: '' },
      AudioPlayer: { props: { url: '/audio.mp3' }, selector: '' },
      List: { props: { children: [] }, selector: '' },
      Tabs: { props: { tabs: [{ title: 'Tab', child: 'label' }] }, selector: '' },
      Modal: { props: { trigger: 'label', content: 'label' }, selector: '' },
      Divider: { props: {}, selector: '' },
      CheckBox: { props: { label: 'Confirm', value: false }, selector: '' },
      ChoicePicker: { props: { options: [], value: [] }, selector: '' },
      Slider: { props: { max: 10, value: 1 }, selector: '' },
      DateTimeInput: { props: { label: 'Date', value: '2026-12-18' }, selector: '' },
    };
    expect(Object.keys(fixtures).sort()).toEqual([...createLabCatalog({}).components.keys()].sort());
    for (const [component, { props, selector }] of Object.entries(fixtures)) {
      const events = [createSurfaceMessage('s1', [
        { id: 'root', component, ...props }, { id: 'label', component: 'Text', text: 'Label' },
      ])];
      const view = renderWithChatSurfaces(<A2uiSurfaceCard name="a2ui" clock={testClock} events={events}
        runStreaming={false} runSucceeded runId="run-1" />);
      expect(view.container.querySelector(selector || '[data-a2ui-status="unrenderable-type"]'), component).toBeInTheDocument();
      view.unmount();
    }
  });

  it('uses the host catalog with the supplied registry on mount and rebuilds on remount in Strict Mode', () => {
    const host = fakeChatSurfaces();
    const catalogFromRegistry = vi.fn(host.a2ui.catalogFromRegistry);
    const surfaces = { ...host, a2ui: { catalogFromRegistry } };
    const first = host.interactiveUi.defaultRegistry;
    const second = { ...first };
    const events = [createSurfaceMessage('s1', [{ id: 'root', component: 'Text', text: 'Strict catalog' }])];
    const initial = <StrictMode>
      <A2uiSurfaceCard key="first" name="a2ui" clock={testClock} events={events}
        runStreaming runSucceeded={false} runId="run-1" registry={first} />
    </StrictMode>;
    const view = renderWithChatSurfaces(initial, { surfaces });
    expect(screen.getByText('Strict catalog')).toBeInTheDocument();
    expect(catalogFromRegistry.mock.calls[0]?.[0].registry).toBe(first);
    const mountCalls = catalogFromRegistry.mock.calls.length;

    view.rerender(<StrictMode>
      <A2uiSurfaceCard key="first" name="a2ui" clock={testClock} events={events}
        runStreaming runSucceeded={false} runId="run-1" registry={second} />
    </StrictMode>);
    expect(catalogFromRegistry).toHaveBeenCalledTimes(mountCalls);
    view.rerender(<StrictMode>
      <A2uiSurfaceCard key="second" name="a2ui" clock={testClock} events={events}
        runStreaming runSucceeded={false} runId="run-1" registry={second} />
    </StrictMode>);
    expect(screen.getByText('Strict catalog')).toBeInTheDocument();
    expect(catalogFromRegistry.mock.calls.at(-1)?.[0].registry).toBe(second);
  });

  it('applies a later updateComponents event on top of the createSurface tree', () => {
    const events = [
      createSurfaceMessage('s1', [{ id: 'root', component: 'Text', text: 'first' }]),
      { version: 'v1.0', updateComponents: { surfaceId: 's1', components: [{ id: 'root', component: 'Text', text: 'second' }] } },
    ];
    renderWithChatSurfaces(<A2uiSurfaceCard name="a2ui" clock={testClock} events={events} runStreaming={false} runSucceeded runId="run-1" />);
    expect(screen.getByText('second')).toBeInTheDocument();
    expect(screen.queryByText('first')).not.toBeInTheDocument();
  });

  it('resolves a rendererOnly local function-call action without needing onAgentAction, and shows its resolved value', async () => {
    const events = [
      createSurfaceMessage('s1', [
        { id: 'root', component: 'Button', child: 'label', action: { functionCall: { call: 'adminReset', args: {} } } },
        { id: 'label', component: 'Text', text: 'Reset' },
      ]),
    ];
    renderWithChatSurfaces(<A2uiSurfaceCard name="a2ui" clock={testClock} events={events} runStreaming runSucceeded={false} runId="run-1" />);
    await userEvent.click(screen.getByRole('button', { name: 'Reset' }));
    expect(screen.queryByText(/has not wired up a live agent-action relay/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Action refused/)).not.toBeInTheDocument();
    // `adminReset`'s impl returns void — the notice must still fire so a local action is never a
    // silent no-op, even when there is nothing meaningful to report back.
    expect(screen.getByText('Local action resolved: (no return value)')).toBeInTheDocument();
  });

  it('shows a local function-call action’s actual return value, not just that it ran', async () => {
    const events = [
      createSurfaceMessage('s1', [
        {
          id: 'root',
          component: 'Button',
          child: 'label',
          action: { functionCall: { call: 'greetUser', args: { name: 'Ada' } } },
        },
        { id: 'label', component: 'Text', text: 'Greet' },
      ]),
    ];
    renderWithChatSurfaces(<A2uiSurfaceCard name="a2ui" clock={testClock} events={events} runStreaming runSucceeded={false} runId="run-1" />);
    await userEvent.click(screen.getByRole('button', { name: 'Greet' }));
    expect(screen.getByText('Local action resolved: Hello, Ada!')).toBeInTheDocument();
  });

  it('calls onAgentAction with the built message for an event-shaped (agent-directed) action', async () => {
    const events = [
      createSurfaceMessage('s1', [
        { id: 'root', component: 'Button', child: 'label', action: { event: { name: 'continue' } } },
        { id: 'label', component: 'Text', text: 'Continue' },
      ]),
    ];
    const onAgentAction = vi.fn();
    renderWithChatSurfaces(<A2uiSurfaceCard name="a2ui" clock={testClock} events={events} runStreaming runSucceeded={false} runId="run-42" onAgentAction={onAgentAction} />);
    await userEvent.click(screen.getByRole('button', { name: 'Continue' }));
    expect(onAgentAction).toHaveBeenCalledTimes(1);
    expect(onAgentAction).toHaveBeenCalledWith(
      'run-42',
      expect.objectContaining({ action: expect.objectContaining({ name: 'continue', surfaceId: 's1', sourceComponentId: 'root' }) }),
    );
  });

  it('still behaves exactly as before for a void-returning onAgentAction host — the original contract, unchanged', async () => {
    // Pins backward compatibility for `A2uiLab.tsx`, which passes a plain `void`-returning callback
    // and must keep working exactly as it did before `onAgentAction` grew a response channel.
    const events = [
      createSurfaceMessage('s1', [
        { id: 'root', component: 'Button', child: 'label', action: { event: { name: 'continue' } } },
        { id: 'label', component: 'Text', text: 'Continue' },
      ]),
    ];
    const onAgentAction = vi.fn(() => undefined);
    renderWithChatSurfaces(<A2uiSurfaceCard name="a2ui" clock={testClock} events={events} runStreaming runSucceeded={false} runId="run-1" onAgentAction={onAgentAction} />);
    await userEvent.click(screen.getByRole('button', { name: 'Continue' }));
    expect(onAgentAction).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(/could not be delivered/)).not.toBeInTheDocument();
    expect(screen.queryByText(/has not wired up/)).not.toBeInTheDocument();
  });

  it('recognizes a hand-built thenable that is not `instanceof Promise` and still shows its failure', async () => {
    // The point of this test: a real `Promise` (via `mockResolvedValue`) would pass an `instanceof
    // Promise` check too, so it can't tell duck-typing apart from that alternative. A hand-built
    // `{ then }` object can — it stands in for what a non-native promise library or a cross-realm
    // promise (e.g. one constructed inside an iframe) would return, which `instanceof Promise` fails
    // to recognize in this realm even though it is a legitimate thenable per the return type.
    const events = [
      createSurfaceMessage('s1', [
        { id: 'root', component: 'Button', child: 'label', action: { event: { name: 'continue' } } },
        { id: 'label', component: 'Text', text: 'Continue' },
      ]),
    ];
    const thenable = {
      then(onFulfilled: (value: { ok: false; reason: string }) => void) {
        onFulfilled({ ok: false, reason: 'hand-built thenable failure' });
      },
    };
    expect(thenable).not.toBeInstanceOf(Promise);
    const onAgentAction = vi.fn(() => thenable as unknown as Promise<{ ok: false; reason: string }>);
    renderWithChatSurfaces(<A2uiSurfaceCard name="a2ui" clock={testClock} events={events} runStreaming runSucceeded={false} runId="run-1" onAgentAction={onAgentAction} />);
    await userEvent.click(screen.getByRole('button', { name: 'Continue' }));
    expect(await screen.findByText('This action could not be delivered: hand-built thenable failure')).toBeInTheDocument();
  });

  it('shows a delivery-failure notice when onAgentAction resolves { ok: false }', async () => {
    const events = [
      createSurfaceMessage('s1', [
        { id: 'root', component: 'Button', child: 'label', action: { event: { name: 'continue' } } },
        { id: 'label', component: 'Text', text: 'Continue' },
      ]),
    ];
    const onAgentAction = vi.fn().mockResolvedValue({ ok: false, reason: 'this surface is no longer waiting for a response' });
    renderWithChatSurfaces(<A2uiSurfaceCard name="a2ui" clock={testClock} events={events} runStreaming runSucceeded={false} runId="run-1" onAgentAction={onAgentAction} />);
    await userEvent.click(screen.getByRole('button', { name: 'Continue' }));
    expect(
      await screen.findByText('This action could not be delivered: this surface is no longer waiting for a response'),
    ).toBeInTheDocument();
    // Still rendered — a delivery failure is a notice, not a replacement for the surface, same
    // posture `refusalNotice` already takes.
    expect(screen.getByRole('button', { name: 'Continue' })).toBeInTheDocument();
  });

  it('shows a delivery-failure notice when onAgentAction rejects', async () => {
    const events = [
      createSurfaceMessage('s1', [
        { id: 'root', component: 'Button', child: 'label', action: { event: { name: 'continue' } } },
        { id: 'label', component: 'Text', text: 'Continue' },
      ]),
    ];
    const onAgentAction = vi.fn().mockRejectedValue(new Error('network down'));
    renderWithChatSurfaces(<A2uiSurfaceCard name="a2ui" clock={testClock} events={events} runStreaming runSucceeded={false} runId="run-1" onAgentAction={onAgentAction} />);
    await userEvent.click(screen.getByRole('button', { name: 'Continue' }));
    expect(await screen.findByText('This action could not be delivered: Select the action again to resend it.')).toBeInTheDocument();
  });

  /**
   * `onAgentAction` is host-supplied, so its promises are not guaranteed to settle in call order.
   * Clearing the notice on each click was not enough on its own: an OLDER click's failure could
   * land after a newer click had already cleared it, repainting a superseded failure next to a
   * control that just worked. Only the latest attempt may write the notice.
   */
  it('ignores an older attempt that settles after a newer one, rather than repainting a superseded failure', async () => {
    const events = [
      createSurfaceMessage('s1', [
        { id: 'root', component: 'Button', child: 'label', action: { event: { name: 'continue' } } },
        { id: 'label', component: 'Text', text: 'Continue' },
      ]),
    ];
    const deferreds: Array<(value: { ok: boolean; reason?: string }) => void> = [];
    const onAgentAction = vi.fn(
      () =>
        new Promise<{ ok: boolean; reason?: string }>((resolve) => {
          deferreds.push(resolve);
        }) as Promise<{ ok: true } | { ok: false; reason: string }>,
    );
    renderWithChatSurfaces(<A2uiSurfaceCard name="a2ui" clock={testClock} events={events} runStreaming runSucceeded={false} runId="run-1" onAgentAction={onAgentAction} />);

    const button = screen.getByRole('button', { name: 'Continue' });
    await userEvent.click(button);
    await userEvent.click(button);
    await waitFor(() => expect(deferreds).toHaveLength(2));

    // Newest settles first and succeeds; the stale one then reports a failure the human has moved past.
    deferreds[1]!({ ok: true });
    deferreds[0]!({ ok: false, reason: 'stale failure from the first click' });
    await waitFor(() => expect(onAgentAction).toHaveBeenCalledTimes(2));

    expect(screen.queryByText(/stale failure from the first click/)).not.toBeInTheDocument();
    expect(screen.queryByText(/could not be delivered/)).not.toBeInTheDocument();
  });

  it('shows no delivery-failure notice when onAgentAction resolves { ok: true }', async () => {
    const events = [
      createSurfaceMessage('s1', [
        { id: 'root', component: 'Button', child: 'label', action: { event: { name: 'continue' } } },
        { id: 'label', component: 'Text', text: 'Continue' },
      ]),
    ];
    const onAgentAction = vi.fn().mockResolvedValue({ ok: true });
    renderWithChatSurfaces(<A2uiSurfaceCard name="a2ui" clock={testClock} events={events} runStreaming runSucceeded={false} runId="run-1" onAgentAction={onAgentAction} />);
    await userEvent.click(screen.getByRole('button', { name: 'Continue' }));
    await waitFor(() => expect(onAgentAction).toHaveBeenCalledTimes(1));
    expect(screen.queryByText(/could not be delivered/)).not.toBeInTheDocument();
  });

  it('clears a stale delivery-failure notice as soon as a later attempt is made', async () => {
    // Cleared at the start of the next `onAgentAction` call, not only on success — the same "no
    // stale notice beside a working control" concern `refusalNotice`'s own clearing already guards
    // against (see the "clears a previous refusal notice" test above).
    const events = [
      createSurfaceMessage('s1', [
        { id: 'root', component: 'Button', child: 'label', action: { event: { name: 'continue' } } },
        { id: 'label', component: 'Text', text: 'Continue' },
      ]),
    ];
    const onAgentAction = vi
      .fn()
      .mockResolvedValueOnce({ ok: false, reason: 'timed out' })
      .mockResolvedValueOnce({ ok: true });
    renderWithChatSurfaces(<A2uiSurfaceCard name="a2ui" clock={testClock} events={events} runStreaming runSucceeded={false} runId="run-1" onAgentAction={onAgentAction} />);
    await userEvent.click(screen.getByRole('button', { name: 'Continue' }));
    expect(await screen.findByText('This action could not be delivered: timed out')).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Continue' }));
    expect(screen.queryByText(/could not be delivered/)).not.toBeInTheDocument();
  });

  it('shows the honest "not wired up" notice for an agent-directed action when onAgentAction is omitted', async () => {
    const events = [
      createSurfaceMessage('s1', [
        { id: 'root', component: 'Button', child: 'label', action: { event: { name: 'continue' } } },
        { id: 'label', component: 'Text', text: 'Continue' },
      ]),
    ];
    renderWithChatSurfaces(<A2uiSurfaceCard name="a2ui" clock={testClock} events={events} runStreaming runSucceeded={false} runId="run-1" />);
    await userEvent.click(screen.getByRole('button', { name: 'Continue' }));
    expect(screen.getByText(/has not wired up a live agent-action relay/)).toBeInTheDocument();
  });

  it('shows a refusal notice for a component type the active catalog rejects, without crashing', () => {
    const events = [createSurfaceMessage('s1', [{ id: 'root', component: 'TotallyMadeUpType' }])];
    renderWithChatSurfaces(<A2uiSurfaceCard name="a2ui" clock={testClock} events={events} runStreaming={false} runSucceeded runId="run-1" />);
    expect(screen.getByText(/A2UI surface refused/)).toBeInTheDocument();
  });

  it('relays a catalog-validation refusal to onAgentAction, not just a local notice — the tool call that opened the surface must be able to learn it was refused', () => {
    // Regression: a real render was refused (a required prop missing) yet the tool call that opened
    // it still returned success to the model, because nothing told it otherwise — this component
    // showed `refusalNotice` locally and stopped there. `onAgentAction` is the surface's only pipe
    // back to whatever opened it (a button click already uses it); a validation error must use the
    // exact same one, not a second bespoke channel.
    const events = [createSurfaceMessage('s1', [{ id: 'root', component: 'Text' }])];
    const onAgentAction = vi.fn();
    renderWithChatSurfaces(<A2uiSurfaceCard name="a2ui" clock={testClock} events={events} runStreaming={false} runSucceeded runId="run-1" onAgentAction={onAgentAction} />);

    expect(screen.getByText(/A2UI surface refused/)).toBeInTheDocument();
    expect(onAgentAction).toHaveBeenCalledTimes(1);
    expect(onAgentAction).toHaveBeenCalledWith(
      'run-1',
      expect.objectContaining({ error: expect.objectContaining({ code: 'VALIDATION_FAILED', surfaceId: 's1' }) }),
    );
  });

  it('clears an earlier refusal once a later message in the same conversation applies cleanly', () => {
    // Regression, caught live: a retry loop (agent gets a validation error, fixes the props, tries
    // again) landed a real, correctly-rendered chart on screen — with the OLD "Action refused" banner
    // still sitting underneath it, because `refusalNotice` only ever got set, never cleared.
    const events = [
      createSurfaceMessage('s1', [{ id: 'root', component: 'TotallyMadeUpType' }]),
      { version: 'v1.0', updateComponents: { surfaceId: 's1', components: [{ id: 'root', component: 'Text', text: 'fixed!' }] } },
    ];
    renderWithChatSurfaces(<A2uiSurfaceCard name="a2ui" clock={testClock} events={events} runStreaming={false} runSucceeded runId="run-1" />);

    expect(screen.getByText('fixed!')).toBeInTheDocument();
    expect(screen.queryByText(/A2UI surface refused/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Action refused/)).not.toBeInTheDocument();
  });

  it('degrades to a visible placeholder for a missing child id instead of crashing', () => {
    const events = [createSurfaceMessage('s1', [{ id: 'root', component: 'Column', children: ['does-not-exist'] }])];
    renderWithChatSurfaces(<A2uiSurfaceCard name="a2ui" clock={testClock} events={events} runStreaming={false} runSucceeded runId="run-1" />);
    expect(screen.getByText(/missing component/)).toBeInTheDocument();
  });

  // These two pin the invariant the renderer's variant classNames rely on: the catalog's zod
  // `.default()` fills `variant` in upstream, so the components carry no `?? 'body'`/`?? 'default'`
  // fallback of their own. If a future catalog change dropped either default, the className would
  // become `a2ui-text-undefined` and these are what would catch it.
  it('emits the default Text variant className when the agent sent no variant', () => {
    const events = [createSurfaceMessage('s1', [{ id: 'root', component: 'Text', text: 'hi' }])];
    renderWithChatSurfaces(<A2uiSurfaceCard name="a2ui" clock={testClock} events={events} runStreaming={false} runSucceeded runId="run-1" />);
    expect(document.querySelector('.a2ui-text')?.className).toBe('a2ui-text a2ui-text-body');
  });

  it('emits the agent-chosen Text and Button variant classNames when they are sent explicitly', () => {
    const events = [
      createSurfaceMessage('s1', [
        { id: 'root', component: 'Button', child: 'label', variant: 'primary', action: { event: { name: 'go' } } },
        { id: 'label', component: 'Text', text: 'Go', variant: 'caption' },
      ]),
    ];
    renderWithChatSurfaces(<A2uiSurfaceCard name="a2ui" clock={testClock} events={events} runStreaming={false} runSucceeded runId="run-1" />);
    expect(document.querySelector('.a2ui-button')?.className).toBe('a2ui-button a2ui-button-primary');
    expect(document.querySelector('.a2ui-text')?.className).toBe('a2ui-text a2ui-text-caption');
  });

  it('renders a Row container, laying its children out alongside a Column for contrast', () => {
    const events = [
      createSurfaceMessage('s1', [
        { id: 'root', component: 'Row', children: ['a', 'b'] },
        { id: 'a', component: 'Text', text: 'left' },
        { id: 'b', component: 'Text', text: 'right' },
      ]),
    ];
    renderWithChatSurfaces(<A2uiSurfaceCard name="a2ui" clock={testClock} events={events} runStreaming={false} runSucceeded runId="run-1" />);
    const row = document.querySelector('.a2ui-row');
    expect(row).not.toBeNull();
    expect(row?.textContent).toBe('leftright');
  });

  it('degrades to a visible placeholder for a circular parent/child reference instead of recursing forever', () => {
    // Agent-authored component graphs are not validated for acyclicity by the interpreter, so the
    // renderer is the only thing standing between a malformed tree and a blown call stack.
    const events = [
      createSurfaceMessage('s1', [
        { id: 'root', component: 'Column', children: ['child'] },
        { id: 'child', component: 'Column', children: ['root'] },
      ]),
    ];
    renderWithChatSurfaces(<A2uiSurfaceCard name="a2ui" clock={testClock} events={events} runStreaming={false} runSucceeded runId="run-1" />);
    expect(screen.getByText(/circular reference at “root”/)).toBeInTheDocument();
    expect(document.querySelector('[data-a2ui-status="cycle"]')).not.toBeNull();
  });

  it('degrades to a visible placeholder for a template (data-bound) child list, which this port does not implement', () => {
    // `ChildList` is a union: an array of ids, or `{componentId, path}` generating one child per
    // data-model item. The interpreter accepts both; this renderer only walks the array form, so
    // the template form must say so out loud rather than render an empty container.
    const events = [
      createSurfaceMessage('s1', [
        { id: 'root', component: 'Column', children: { componentId: 'item', path: '/rows' } },
        { id: 'item', component: 'Text', text: 'row' },
      ]),
    ];
    renderWithChatSurfaces(<A2uiSurfaceCard name="a2ui" clock={testClock} events={events} runStreaming={false} runSucceeded runId="run-1" />);
    expect(screen.getByText(/dynamic \(template\) child lists are not implemented/)).toBeInTheDocument();
    expect(document.querySelector('[data-a2ui-status="unimplemented-template-list"]')).not.toBeNull();
  });

  it('degrades to a visible placeholder for a catalog component this renderer has no case for', () => {
    // `Divider` is one of the 18 the catalog validates, so it lands in the component map — but this
    // port only has React cases for Text/Column/Row/Button. That gap must be visible, not silent.
    const events = [createSurfaceMessage('s1', [{ id: 'root', component: 'Divider' }])];
    renderWithChatSurfaces(<A2uiSurfaceCard name="a2ui" clock={testClock} events={events} runStreaming={false} runSucceeded runId="run-1" />);
    expect(screen.getByText(/no renderer yet for component type “Divider”/)).toBeInTheDocument();
    expect(document.querySelector('[data-a2ui-status="unrenderable-type"]')).not.toBeNull();
  });

  it('shows an unresolved marker in place of text whose data binding points at nothing', () => {
    const events = [
      createSurfaceMessage('s1', [{ id: 'root', component: 'Text', text: { path: '/user/name' } }]),
    ];
    renderWithChatSurfaces(<A2uiSurfaceCard name="a2ui" clock={testClock} events={events} runStreaming={false} runSucceeded runId="run-1" />);
    expect(screen.getByText('⚠ unresolved (PATH_NOT_FOUND)')).toBeInTheDocument();
  });

  it('stringifies a text binding that resolves to a non-string rather than rendering nothing', () => {
    const events = [
      { version: 'v1.0', createSurface: { surfaceId: 's1', catalogId: CATALOG_ID, components: [{ id: 'root', component: 'Text', text: { path: '/count' } }], dataModel: { count: 42 } } },
    ];
    renderWithChatSurfaces(<A2uiSurfaceCard name="a2ui" clock={testClock} events={events} runStreaming={false} runSucceeded runId="run-1" />);
    expect(screen.getByText('42')).toBeInTheDocument();
  });

  it('surfaces an out-of-band protocol violation (no message key) as a refusal, with no surface to attribute it to', () => {
    // A malformed envelope carries no surfaceId, so the interpreter reports it via
    // `unattributedViolation` instead of a wire-shaped error — the only channel left is the UI.
    renderWithChatSurfaces(<A2uiSurfaceCard name="a2ui" clock={testClock} events={[{ version: 'v1.0' }]} runStreaming={false} runSucceeded runId="run-1" />);
    expect(screen.getByText(/A2UI surface refused/)).toBeInTheDocument();
  });

  it('survives a null event in the stream, treating it as an unattributable violation', () => {
    renderWithChatSurfaces(<A2uiSurfaceCard name="a2ui" clock={testClock} events={[null]} runStreaming={false} runSucceeded runId="run-1" />);
    expect(screen.getByText(/A2UI surface refused/)).toBeInTheDocument();
  });

  it('shows an "Action refused" notice over the still-rendered surface when an action cannot be built', async () => {
    // `logServerEvent` is `agentOnly`: the renderer must refuse to run it rather than execute an
    // agent-side function on the agent's behalf. The surface itself stays mounted and usable.
    const events = [
      createSurfaceMessage('s1', [
        { id: 'root', component: 'Button', child: 'label', action: { functionCall: { call: 'logServerEvent', args: {} } } },
        { id: 'label', component: 'Text', text: 'Log it' },
      ]),
    ];
    renderWithChatSurfaces(<A2uiSurfaceCard name="a2ui" clock={testClock} events={events} runStreaming={false} runSucceeded runId="run-1" />);
    await userEvent.click(screen.getByRole('button', { name: 'Log it' }));
    expect(screen.getByText(/Action refused: .*callableFrom="agentOnly"/)).toBeInTheDocument();
    // Still rendered — the refusal is a notice, not a replacement for the surface.
    expect(screen.getByRole('button', { name: 'Log it' })).toBeInTheDocument();
  });

  it('formats a non-string local action result as JSON rather than dropping it', async () => {
    const events = [
      createSurfaceMessage('s1', [
        { id: 'root', component: 'Button', child: 'label', action: { functionCall: { call: 'not', args: { value: false } } } },
        { id: 'label', component: 'Text', text: 'Negate' },
      ]),
    ];
    renderWithChatSurfaces(<A2uiSurfaceCard name="a2ui" clock={testClock} events={events} runStreaming={false} runSucceeded runId="run-1" />);
    await userEvent.click(screen.getByRole('button', { name: 'Negate' }));
    expect(screen.getByText('Local action resolved: true')).toBeInTheDocument();
  });

  it('clears a previous refusal notice once a later action succeeds', async () => {
    // `refusalNotice` is sticky state, so a surface that recovers must not keep showing a stale
    // refusal next to a working control.
    const events = [
      createSurfaceMessage('s1', [
        { id: 'root', component: 'Row', children: ['bad', 'good'] },
        { id: 'bad', component: 'Button', child: 'bad-label', action: { functionCall: { call: 'logServerEvent', args: {} } } },
        { id: 'bad-label', component: 'Text', text: 'Refuse me' },
        { id: 'good', component: 'Button', child: 'good-label', action: { functionCall: { call: 'greetUser', args: { name: 'Ada' } } } },
        { id: 'good-label', component: 'Text', text: 'Greet' },
      ]),
    ];
    renderWithChatSurfaces(<A2uiSurfaceCard name="a2ui" clock={testClock} events={events} runStreaming={false} runSucceeded runId="run-1" />);
    await userEvent.click(screen.getByRole('button', { name: 'Refuse me' }));
    expect(screen.getByText(/Action refused/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Greet' }));
    expect(screen.queryByText(/Action refused/)).not.toBeInTheDocument();
    expect(screen.getByText('Local action resolved: Hello, Ada!')).toBeInTheDocument();
  });

  it('replaces a pending agent-action notice when a local action runs afterwards, and vice versa', async () => {
    // The two notices are mutually exclusive by construction — showing both would tell the user the
    // same click both went to the agent and resolved locally.
    const events = [
      createSurfaceMessage('s1', [
        { id: 'root', component: 'Row', children: ['agent', 'local'] },
        { id: 'agent', component: 'Button', child: 'agent-label', action: { event: { name: 'continue' } } },
        { id: 'agent-label', component: 'Text', text: 'To agent' },
        { id: 'local', component: 'Button', child: 'local-label', action: { functionCall: { call: 'greetUser', args: { name: 'Ada' } } } },
        { id: 'local-label', component: 'Text', text: 'Locally' },
      ]),
    ];
    renderWithChatSurfaces(<A2uiSurfaceCard name="a2ui" clock={testClock} events={events} runStreaming={false} runSucceeded runId="run-1" />);
    await userEvent.click(screen.getByRole('button', { name: 'To agent' }));
    expect(screen.getByText(/has not wired up a live agent-action relay/)).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Locally' }));
    expect(screen.queryByText(/has not wired up a live agent-action relay/)).not.toBeInTheDocument();
    expect(screen.getByText('Local action resolved: Hello, Ada!')).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'To agent' }));
    expect(screen.getByText(/has not wired up a live agent-action relay/)).toBeInTheDocument();
    expect(screen.queryByText(/Local action resolved/)).not.toBeInTheDocument();
  });

  // --- registry components (shadcn/recharts), merged into this card's own catalog -------------

  it('renders a registry-sourced shadcn component inside a Card, not the placeholder', () => {
    const events = [
      createSurfaceMessage('s1', [
        { id: 'root', component: 'Card', child: 'btn' },
        { id: 'btn', component: 'shadcn.button', label: 'Publish' },
      ]),
    ];
    renderWithChatSurfaces(<A2uiSurfaceCard name="a2ui" clock={testClock} events={events} runStreaming runSucceeded={false} runId="run-1" />, { surfaces: hostChatSurfaces() });
    expect(document.querySelector('.a2ui-card')).not.toBeNull();
    expect(screen.queryByText(/no renderer yet for component type/)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Publish' })).toBeInTheDocument();
  });

  it('renders the legacy pie chart data as a styled table without a provider', () => {
    const events = [
      createSurfaceMessage('s1', [
        { id: 'root', component: 'Column', children: ['title', 'chart'] },
        { id: 'title', component: 'Text', text: 'Posts vs Pages' },
        {
          id: 'chart',
          component: 'recharts.pie-chart',
          data: [
            { name: 'Posts', value: 12 },
            { name: 'Pages', value: 4 },
          ],
        },
      ]),
    ];
    renderWithChatSurfaces(<A2uiSurfaceCard name="a2ui" clock={testClock} events={events} runStreaming runSucceeded={false} runId="run-1" />, { surfaces: hostChatSurfaces() });
    expect(screen.getByText('Posts vs Pages')).toBeInTheDocument();
    expect(screen.getByRole('table')).toHaveTextContent('Posts12Pages4');
    expect(document.querySelector('svg.recharts-surface')).toBeNull();
    expect(screen.queryByText(/no renderer yet for component type/)).not.toBeInTheDocument();
  });
});
