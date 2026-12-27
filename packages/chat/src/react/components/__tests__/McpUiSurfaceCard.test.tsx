/**
 * `McpUiSurfaceCard` after the `@jini-ai/ui` `@mcp-ui/client` swap (see `useMcpUiHost.ts`'s module
 * doc in `@jini-ai/ui` for the full picture). Every View this card renders now mounts through the
 * real `AppRenderer` rather than a hand-rolled `srcdoc` iframe — a real, separately-served sandbox
 * proxy page is required, so every test below supplies one (a fake but well-formed URL; jsdom does
 * not actually navigate to it, matching the same boundary this session's PoC and `McpUiHost.test.tsx`
 * both draw: assert on `AppRenderer`'s real, unmocked, synchronous mount behavior, not on a live
 * handshake jsdom cannot perform).
 *
 * One test the OLD suite had is INTENTIONALLY NOT reproduced here: driving a real `size-changed`
 * report through to a clamped height. That relied on `host-message-source.ts`'s shared `window`
 * listener, which `@mcp-ui/client`'s `AppRenderer` does not expose an equivalent seam for — the
 * equivalent behavior (maxHeight clamping a real onSizeChanged report) is covered directly, by
 * invoking the real callback function, in `@jini-ai/ui`'s `useMcpUiHost.test.tsx`.
 */
import { waitFor } from '@testing-library/react';
import { SURFACE_EXCHANGE_META } from '../../../core/surface-recovery.js';
import type { RecoverableMcpUiToolCaller } from '../../features/chat-pane/create-mcp-ui-tool-caller.js';
import { renderWithChatSurfaces } from '../../__tests__/fake-chat-surfaces.js';
import { hostChatSurfaces } from '../../__tests__/host-chat-surfaces.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MCP_UI_EXT_EVENT_NAME, McpUiSurfaceCard, mcpUiSurfaceSlotKey, registerMcpUiSurfaceRenderer } from '../McpUiSurfaceCard.js';
import {
  MCP_UI_ACTION_PLAN_META_KEY,
  MCP_UI_EXPIRES_AT_META_KEY,
  MCP_UI_MIME_TYPE,
} from '@jini-ai/protocol/mcp-ui';
import { fakeClock } from '../../hooks/__tests__/fake-surface-expiry-clock.js';
import { clearExtEventRenderers, extEventSlot, getExtEventRenderer, registerExtEventRenderer } from '../../ext-event-renderer-registry.js';
import type { ChatMessage } from '../../../core/index.js';
import { MessageRow } from '../MessageRow.js';

const SANDBOX_URL = new URL('https://sandbox.example.test/sandbox_proxy.html');

function resourceEvent(uri: string, text: string, meta?: Record<string, unknown>) {
  return {
    type: 'resource',
    resource: { uri, mimeType: MCP_UI_MIME_TYPE, text, ...(meta === undefined ? {} : { _meta: meta }) },
  };
}

const BASE_PROPS = {
  name: MCP_UI_EXT_EVENT_NAME,
  runStreaming: false,
  runSucceeded: true,
  runId: 'run-1',
  sandboxProxyUrl: SANDBOX_URL,
} as const;

afterEach(() => {
  clearExtEventRenderers();
});

describe('McpUiSurfaceCard', () => {
  it('closes a receipt-owned card as Answered before readable answer text arrives', () => {
    const events = [resourceEvent('ui://question/receipt-only', '<form>Choose</form>')];
    const call = { id: 'receipt-only', name: 'assistant_ask_choice', input: { title: 'Next step' } };
    const { container, getByRole, rerender } = renderWithChatSurfaces(
      <McpUiSurfaceCard {...BASE_PROPS} runStreaming events={events} call={call} answerRecorded />,
    );
    expect(getByRole('status').textContent).toBe('Next step: Answered');
    expect(container.querySelector('iframe')).toBeNull();
    expect(container.querySelector('.jini-message-user')).toBeNull();
    rerender(<McpUiSurfaceCard {...BASE_PROPS} runStreaming events={events} call={call} answerRecorded answerText="Preview" />);
    expect(getByRole('status').textContent).toBe('Next step: Preview');
    expect(container.querySelector('.jini-message-user')).toBeNull();
  });

  it('keeps the privacy-policy question and chosen label together live and on transcript replay', () => {
    registerExtEventRenderer({
      name: MCP_UI_EXT_EVENT_NAME,
      renderer: (props) => <McpUiSurfaceCard {...props} sandboxProxyUrl={SANDBOX_URL} />,
    }, { slotKey: mcpUiSurfaceSlotKey });
    const question = { title: 'Replace or update the privacy policy?', options: [
      { value: 'replace', label: 'Replace' }, { value: 'update', label: 'Update' },
    ] };
    const message: ChatMessage = { id: 'privacy', role: 'assistant', content: '', runStatus: 'running', events: [
      { kind: 'tool_use', id: 'choice', name: 'assistant_ask_choice', input: question },
      { kind: 'ext', name: MCP_UI_EXT_EVENT_NAME, data: resourceEvent('ui://question/privacy', '<h1>Replace or update the privacy policy?</h1>') },
      { kind: 'ext', name: 'user_message', data: { id: 'picked', toolUseId: 'choice', text: 'Update', optimistic: true } },
    ] };
    const live = renderWithChatSurfaces(<MessageRow message={message} runStreaming />);
    expect(live.container.querySelector('.mcpui-surface-card-closed')?.textContent).toBe('Replace or update the privacy policy?: Update');
    expect(live.container.querySelectorAll('.jini-message-user')).toHaveLength(1);
    expect(live.container.querySelector('iframe')).toBeNull();
    live.unmount();
    const { container } = renderWithChatSurfaces(<MessageRow message={{ ...message, runStatus: 'succeeded', events: [
      ...message.events!.slice(0, 2),
      { kind: 'tool_result', toolUseId: 'choice', content: '{"submitted":true,"choice":"update"}', isError: false },
    ] }} />);
    expect(container.querySelector('.mcpui-surface-card-closed')?.textContent).toBe('Replace or update the privacy policy?: Update');
    expect(container.querySelectorAll('.jini-message-user')).toHaveLength(1);
    expect(container.querySelector('iframe')).toBeNull();
  });

  it('keeps the same choice summary before and after result replay, with exactly one receipt-owned bubble', () => {
    const events = [resourceEvent('ui://question/replay', '<form>Choose</form>')];
    const call = { id: 'question', name: 'assistant_ask_choice', input: {
      title: 'Next step', singleSelect: { options: [{ value: 'preview', label: 'Preview the changes' }] },
    } };
    const { container, getByRole, rerender } = renderWithChatSurfaces(<McpUiSurfaceCard {...BASE_PROPS} runStreaming
      events={events} call={call} answered answerText="Preview the changes" />);
    expect(getByRole('status')).toHaveTextContent('Next step: Preview the changes');
    expect(container.querySelector('.jini-message-user')).toHaveTextContent('Preview the changes');
    expect(container.querySelector('iframe')).toBeNull();
    rerender(<McpUiSurfaceCard {...BASE_PROPS} events={events} answerRecorded
      call={{ ...call, result: { content: '{"submitted":true,"choice":"preview"}', isError: false } }} />);
    expect(getByRole('status')).toHaveTextContent('Next step: Preview the changes');
    expect(container.querySelector('.jini-message-user')).toBeNull();
    expect(container.querySelector('iframe')).toBeNull();
  });

  it.each(['question', 'prompt'])('keeps the closed %s with selected labels after its answer receipt renders', field => {
    const { container, getByRole } = renderWithChatSurfaces(<McpUiSurfaceCard {...BASE_PROPS}
      events={[resourceEvent('ui://question/answered', '<form>Pick</form>')]} answerRecorded
      answerText="embed, api" call={{ name: 'assistant_ask_choice', input: {
        title: '', [field]: 'How should we publish?', options: [
          { value: 'embed', label: 'Embed the widget' }, { value: 'api', label: 'Use the API' },
        ],
      }, result: { content: '{"submitted":true,"selections":["embed","api"]}', isError: false } }} />);
    expect(getByRole('status')).toHaveTextContent('How should we publish?: Embed the widget, Use the API');
    expect(container.querySelector('iframe')).toBeNull();
    expect(container.querySelector('.jini-message-user')).toBeNull();
  });

  describe('a question nobody can answer any more is shown closed, not answerable', () => {
    const card = [resourceEvent('ui://consumer/ask-choice/x/1', '<form>pick one</form>')];
    const askCall = { name: 'assistant_ask_choice', input: { title: 'Pick a plan' } };

    it('shows the selected answer as a user bubble, with no live frame', () => {
      const { container } = renderWithChatSurfaces(
        <McpUiSurfaceCard {...BASE_PROPS} runStreaming events={card} call={{ ...askCall, result: { content: '{"submitted":true,"choice":"Alpha"}', isError: false } }} />,
      );
      expect(container.querySelector('.jini-message-user .jini-message-content')?.textContent).toBe('Alpha');
      expect(container.querySelector('.mcpui-surface-card-closed')).toHaveTextContent('Pick a plan: Alpha');
      expect(container.querySelector('iframe')).toBeNull();
    });

    it('shows "This question expired" when the call ended without an answer', () => {
      const { container, getByRole } = renderWithChatSurfaces(
        <McpUiSurfaceCard
          {...BASE_PROPS}
          runStreaming
          events={card}
          call={{ ...askCall, result: { content: '{"submitted":false,"reason":"expired","note":"The administrator did not respond before the form expired."}', isError: false } }}
        />,
      );
      expect(getByRole('status').textContent).toBe('Pick a plan: This question expired');
      expect(container.querySelector('iframe')).toBeNull();
    });

    it('shows "This question expired" when the run ended while the question was still open', () => {
      const { container, getByRole } = renderWithChatSurfaces(<McpUiSurfaceCard {...BASE_PROPS} runStreaming={false} events={card} call={askCall} />);
      expect(getByRole('status').textContent).toBe('Pick a plan: This question expired');
      expect(container.querySelector('iframe')).toBeNull();
    });

    it('stays live while the run is streaming and the call is waiting', async () => {
      const { container } = renderWithChatSurfaces(<McpUiSurfaceCard {...BASE_PROPS} runStreaming events={card} call={askCall} />);
      await waitFor(() => expect(container.querySelectorAll('iframe')).toHaveLength(1));
    });

    it('keeps showing an outcome the tool sent back for the same card after the answer', async () => {
      const { container } = renderWithChatSurfaces(
        <McpUiSurfaceCard
          {...BASE_PROPS}
          events={[...card, resourceEvent('ui://consumer/ask-choice/x/1', '<p>Saved.</p>')]}
          call={{ ...askCall, result: { content: '{"saved":true}', isError: false } }}
        />,
      );
      await waitFor(() => expect(container.querySelectorAll('iframe')).toHaveLength(1));
    });
  });

  describe('a card with an answer deadline counts down, then closes when it passes', () => {
    const DEADLINE = 1_700_000_300_000;
    const approval = [resourceEvent('ui://consumer/approve/x/1', '<p>Allow?</p>', { [MCP_UI_EXPIRES_AT_META_KEY]: DEADLINE })];
    const approveCall = { name: 'mcp__crm__send_email', input: {} };

    it('shows the time left under the live card and ticks it down', async () => {
      const fake = fakeClock(DEADLINE - 3_000);
      const { container, getByRole } = renderWithChatSurfaces(
        <McpUiSurfaceCard {...BASE_PROPS} runStreaming events={approval} call={approveCall} expiryClock={fake.clock} />,
      );
      await waitFor(() => expect(container.querySelectorAll('iframe')).toHaveLength(1));
      expect(getByRole('timer').textContent).toBe('Expires in 0:03');
      fake.advance(1_000);
      expect(getByRole('timer').textContent).toBe('Expires in 0:02');
    });

    it('closes as "This question expired", with no live frame or buttons, once the deadline passes', () => {
      const fake = fakeClock(DEADLINE - 1_000);
      const { container, getByRole, queryByRole } = renderWithChatSurfaces(
        <McpUiSurfaceCard {...BASE_PROPS} runStreaming events={approval} call={approveCall} expiryClock={fake.clock} />,
      );
      expect(queryByRole('timer')).not.toBeNull();
      fake.advance(1_000);
      expect(getByRole('status').textContent).toBe('This question expired');
      expect(container.querySelector('iframe')).toBeNull();
      expect(queryByRole('timer')).toBeNull();
    });

    // Owner, 2026-10-11: after Confirm the card read "Done." while "Expires in 4:14" kept counting
    // under it — the confirmed work held the call open. An answered card has no deadline left.
    it('drops the countdown, and never closes as expired, once the card is answered', async () => {
      const fake = fakeClock(DEADLINE - 3_000);
      const { container, queryByRole } = renderWithChatSurfaces(
        <McpUiSurfaceCard {...BASE_PROPS} runStreaming events={approval} call={approveCall} expiryClock={fake.clock} answered />,
      );
      await waitFor(() => expect(container.querySelectorAll('iframe')).toHaveLength(1));
      expect(queryByRole('timer')).toBeNull();
      fake.advance(5_000);
      expect(queryByRole('status')).toBeNull();
      expect(container.querySelectorAll('iframe')).toHaveLength(1);
    });

    it('opens already closed when the deadline passed before it rendered', () => {
      const fake = fakeClock(DEADLINE + 5_000);
      const { container, getByRole } = renderWithChatSurfaces(
        <McpUiSurfaceCard {...BASE_PROPS} runStreaming events={approval} call={approveCall} expiryClock={fake.clock} />,
      );
      expect(getByRole('status').textContent).toBe('This question expired');
      expect(container.querySelector('iframe')).toBeNull();
    });

    it('still says "Answered" for a card answered before its deadline passed', () => {
      const fake = fakeClock(DEADLINE + 5_000);
      const { getByRole } = renderWithChatSurfaces(
        <McpUiSurfaceCard
          {...BASE_PROPS}
          events={approval}
          call={{ ...approveCall, result: { content: '{"sent":true}', isError: false } }}
          expiryClock={fake.clock}
        />,
      );
      expect(getByRole('status').textContent).toBe('Answered');
    });

    it.each([
      ['run canceled', 'Cancelled'],
      ['Error: the tool call was interrupted', 'Done'],
      ['Error: run ended before an answer', 'This question expired'],
    ])('never says "Answered" for a failed call (%s)', (content, label) => {
      const { getByRole } = renderWithChatSurfaces(
        <McpUiSurfaceCard {...BASE_PROPS} events={approval} call={{ ...approveCall, result: { content, isError: true } }} />,
      );
      expect(getByRole('status').textContent).toBe(label);
    });

    it('says "Cancelled" for a card the person cancelled, never "Answered"', () => {
      const fake = fakeClock(DEADLINE + 5_000);
      const { getByRole } = renderWithChatSurfaces(
        <McpUiSurfaceCard
          {...BASE_PROPS}
          events={approval}
          call={{ ...approveCall, result: { content: '{"cancelled":true,"note":"The user cancelled. Nothing was changed."}', isError: false } }}
          expiryClock={fake.clock}
        />,
      );
      expect(getByRole('status').textContent).toBe('Cancelled');
    });

    it("says \"Cancelled\" when the card's call is the agent CLI's own, which nests the result under `output`", () => {
      const fake = fakeClock(DEADLINE + 5_000);
      const content = '{"executionId":"e1","status":"completed","output":{"cancelled":true}}';
      const { getByRole } = renderWithChatSurfaces(
        <McpUiSurfaceCard
          {...BASE_PROPS}
          events={approval}
          call={{ ...approveCall, result: { content, isError: false } }}
          expiryClock={fake.clock}
        />,
      );
      expect(getByRole('status').textContent).toBe('Cancelled');
    });

    it('shows no countdown for a card without a deadline', async () => {
      const fake = fakeClock(DEADLINE);
      const { container, queryByRole } = renderWithChatSurfaces(
        <McpUiSurfaceCard {...BASE_PROPS} runStreaming events={[resourceEvent('ui://a/1', '<p>a</p>')]} expiryClock={fake.clock} />,
      );
      await waitFor(() => expect(container.querySelectorAll('iframe')).toHaveLength(1));
      expect(queryByRole('timer')).toBeNull();
      expect(fake.liveTickers()).toBe(0);
    });

    it('counts nothing down for a group of several cards, which has no single deadline', async () => {
      const fake = fakeClock(DEADLINE - 3_000);
      const { container, queryByRole } = renderWithChatSurfaces(
        <McpUiSurfaceCard
          {...BASE_PROPS}
          runStreaming
          events={[...approval, resourceEvent('ui://b/2', '<p>b</p>', { [MCP_UI_EXPIRES_AT_META_KEY]: DEADLINE })]}
          expiryClock={fake.clock}
        />,
      );
      await waitFor(() => expect(container.querySelectorAll('iframe')).toHaveLength(2));
      expect(queryByRole('timer')).toBeNull();
    });
  });

  it('renders one real sandboxed iframe per resource, pointed at the given sandbox proxy URL', async () => {
    const { container } = renderWithChatSurfaces(<McpUiSurfaceCard {...BASE_PROPS} events={[resourceEvent('ui://a/1', '<p>one</p>')]} />, { surfaces: hostChatSurfaces() });
    await waitFor(() => expect(container.querySelectorAll('iframe')).toHaveLength(1));
    const frame = container.querySelector('iframe')!;
    expect(frame.src).toBe(SANDBOX_URL.href);
  });

  it('collapses repeated events for one URI to the latest document, not two dialogs', async () => {
    const { container } = renderWithChatSurfaces(
      <McpUiSurfaceCard
        {...BASE_PROPS}
        events={[resourceEvent('ui://a/1', '<p>first</p>'), resourceEvent('ui://a/1', '<p>second</p>')]}
      />, { surfaces: hostChatSurfaces() }
    );
    await waitFor(() => expect(container.querySelectorAll('iframe')).toHaveLength(1));
    // One resource, one card wrapper — the "second" event replaced "first" rather than stacking.
    expect(container.querySelectorAll('[data-mcpui-host]')).toHaveLength(1);
  });

  it('starts a new iframe session for equal-length HTML updates and URI changes', async () => {
    const first = resourceEvent('ui://a/1', '<p>one</p>');
    const update = resourceEvent('ui://a/1', '<p>two</p>');
    const replacement = resourceEvent('ui://b/2', '<p>two</p>');
    const view = renderWithChatSurfaces(<McpUiSurfaceCard {...BASE_PROPS} events={[first]} />, {
      surfaces: hostChatSurfaces(),
    });
    await waitFor(() => expect(view.container.querySelector('iframe')).not.toBeNull());
    const initialFrame = view.container.querySelector('iframe');
    view.rerender(<McpUiSurfaceCard {...BASE_PROPS} events={[first, update]} />);
    const updatedFrame = await waitFor(() => {
      const frame = view.container.querySelector('iframe');
      expect(frame).not.toBeNull();
      expect(frame).not.toBe(initialFrame);
      return frame;
    });
    view.rerender(<McpUiSurfaceCard {...BASE_PROPS} events={[replacement]} />);
    await waitFor(() => {
      const frame = view.container.querySelector('iframe');
      expect(frame).not.toBeNull();
      expect(frame).not.toBe(updatedFrame);
    });
  });

  it('renders distinct URIs as separate views, in first-appearance order', async () => {
    const { container } = renderWithChatSurfaces(
      <McpUiSurfaceCard
        {...BASE_PROPS}
        events={[resourceEvent('ui://a/1', '<p>a</p>'), resourceEvent('ui://b/2', '<p>b</p>'), resourceEvent('ui://a/1', '<p>a2</p>')]}
      />, { surfaces: hostChatSurfaces() }
    );
    await waitFor(() => expect(container.querySelectorAll('[data-mcpui-host]')).toHaveLength(2));
    const wrappers = [...container.querySelectorAll('[data-mcpui-host]')];
    expect(wrappers.map((wrapper) => wrapper.getAttribute('aria-label'))).toEqual(['ui://a/1', 'ui://b/2']);
  });

  it('honors a preferred frame height as the initial (pre-handshake) height, and ignores a non-pixel one', () => {
    const { container } = renderWithChatSurfaces(
      <McpUiSurfaceCard
        {...BASE_PROPS}
        events={[
          resourceEvent('ui://a/1', '<p>a</p>', { 'mcpui.dev/ui-preferred-frame-size': ['400px', '480px'] }),
          resourceEvent('ui://b/2', '<p>b</p>', { 'mcpui.dev/ui-preferred-frame-size': ['auto', 'auto'] }),
          resourceEvent('ui://c/3', '<p>c</p>'),
        ]}
      />, { surfaces: hostChatSurfaces() }
    );
    const wrapperFor = (uri: string) =>
      [...container.querySelectorAll('[data-mcpui-host]')].find((el) => el.getAttribute('aria-label') === uri) as HTMLElement;
    expect(wrapperFor('ui://a/1').style.height).toBe('480px');
    // "auto" parses to NaN — falling back to the default beats rendering height: NaNpx.
    expect(wrapperFor('ui://b/2').style.height).toBe('220px');
    expect(wrapperFor('ui://c/3').style.height).toBe('220px');
  });

  it('says so visibly when an mcp-ui event carried nothing renderable', () => {
    const { container, getByRole, queryByLabelText } = renderWithChatSurfaces(
      <McpUiSurfaceCard {...BASE_PROPS} events={[{ type: 'text', text: 'not a resource' }, null]} />,
    );
    expect(getByRole('status').textContent).toBe('This MCP-UI event carried no renderable resource.');
    expect(queryByLabelText(/ui:\/\//)).toBeNull();
    expect(container.querySelector('iframe')).toBeNull();
  });

  describe('the agent-visible mirror (Task 2b)', () => {
    const PLAN = {
      title: 'Publish the site?',
      actions: [{ id: 'confirm', label: 'Publish', variant: 'danger' }, { id: 'cancel', label: 'Cancel' }],
    };

    it('publishes a status-role, agent-discoverable region when the resource carries an action plan', () => {
      const { container } = renderWithChatSurfaces(
        <McpUiSurfaceCard
          {...BASE_PROPS}
          events={[resourceEvent('ui://consumer/deployment-execute-static-publish/abc123', '<p>a</p>', { [MCP_UI_ACTION_PLAN_META_KEY]: PLAN })]}
        />,
      );
      const mirror = container.querySelector('[data-agent-role="status"]');
      expect(mirror).not.toBeNull();
      expect(mirror).toHaveAttribute('data-agent-element', 'mcp-ui-pending-ui-consumer-deployment-execute-static-publish-abc123');
      expect(mirror).toHaveAttribute('aria-hidden', 'true');
      expect(mirror?.getAttribute('data-agent-label')).toContain('Publish the site?');
      expect(mirror?.getAttribute('data-agent-label')).toContain('Publish');
      expect(mirror?.getAttribute('data-agent-label')).toContain('Cancel');
    });

    it('keeps the scheme as the handle for a bare ui:// URI, and says "none" for a plan without buttons', () => {
      const { container } = renderWithChatSurfaces(
        <McpUiSurfaceCard {...BASE_PROPS} events={[resourceEvent('ui://', '<p>a</p>', { [MCP_UI_ACTION_PLAN_META_KEY]: { title: 'Acknowledge?', actions: [] } })]} />,
      );
      const mirror = container.querySelector('[data-agent-role="status"]');
      expect(mirror).toHaveAttribute('data-agent-element', 'mcp-ui-pending-ui');
      expect(mirror).toHaveAttribute('data-agent-label', 'A confirmation is pending human response: "Acknowledge?". Buttons: none.');
    });

    it('hides the mirror from sighted users too, not just screen readers — the real dialog is already visible in the frame', () => {
      const { container } = renderWithChatSurfaces(
        <McpUiSurfaceCard
          {...BASE_PROPS}
          events={[resourceEvent('ui://a/1', '<p>a</p>', { [MCP_UI_ACTION_PLAN_META_KEY]: PLAN })]}
        />,
      );
      const mirror = container.querySelector('[data-agent-role="status"]') as HTMLElement;
      expect(mirror.style.display).toBe('none');
    });

    it('renders no mirror at all for a surface with no action plan (e.g. a non-confirmation view)', () => {
      const { container } = renderWithChatSurfaces(<McpUiSurfaceCard {...BASE_PROPS} events={[resourceEvent('ui://a/1', '<p>a</p>')]} />);
      expect(container.querySelector('[data-agent-role="status"]')).toBeNull();
    });

    it('never gives an individual action its own data-agent-element handle -- page.click does not consult data-agent-role, so publishing one would let the same live agent answer its own confirmation', () => {
      const { container } = renderWithChatSurfaces(
        <McpUiSurfaceCard
          {...BASE_PROPS}
          events={[resourceEvent('ui://a/1', '<p>a</p>', { [MCP_UI_ACTION_PLAN_META_KEY]: PLAN })]}
        />,
      );
      // The mirror region itself is the only [data-agent-element] node this component renders in
      // the parent DOM — no per-action "confirm"/"cancel" handle anywhere outside the sandboxed frame.
      const tagged = [...container.querySelectorAll('[data-agent-element]')];
      expect(tagged).toHaveLength(1);
      expect(tagged[0]).toHaveAttribute('data-agent-role', 'status');
    });
  });

  it('passes the tool executor and link handler through to each view without throwing', async () => {
    const onToolCall = vi.fn();
    const onOpenLink = vi.fn();
    // Rendering without throwing is what this proves at this layer: `useMcpUiHost` reads them from
    // its options, and the protocol paths that actually CALL them are covered directly (invoking the
    // real onCallTool/onOpenLink functions) in `@jini-ai/ui`'s `useMcpUiHost.test.tsx`.
    const { container } = renderWithChatSurfaces(
      <McpUiSurfaceCard {...BASE_PROPS} events={[resourceEvent('ui://a/1', '<p>a</p>')]} onToolCall={onToolCall} onOpenLink={onOpenLink} />,
    );
    await waitFor(() => expect(container.querySelector('iframe')).not.toBeNull());
  });
});

describe('registerMcpUiSurfaceRenderer', () => {
  it('claims the mcp-ui ext-event name and renders through the card', async () => {
    const onToolCall = vi.fn();
    const onOpenLink = vi.fn();
    const unregister = registerMcpUiSurfaceRenderer({ sandboxProxyUrl: SANDBOX_URL, onToolCall, onOpenLink });

    const renderer = getExtEventRenderer({ name: MCP_UI_EXT_EVENT_NAME });
    expect(renderer).toBeTypeOf('function');
    const { container } = renderWithChatSurfaces(<>{renderer!({ ...BASE_PROPS, events: [resourceEvent('ui://a/1', '<p>a</p>')] })}</>);
    await waitFor(() => expect(container.querySelector('iframe')).not.toBeNull());

    unregister();
    expect(getExtEventRenderer({ name: MCP_UI_EXT_EVENT_NAME })).toBeUndefined();
  });

  it('registers with only the required sandboxProxyUrl', async () => {
    registerMcpUiSurfaceRenderer({ sandboxProxyUrl: SANDBOX_URL });
    const renderer = getExtEventRenderer({ name: MCP_UI_EXT_EVENT_NAME })!;
    const { container } = renderWithChatSurfaces(<>{renderer({ ...BASE_PROPS, events: [resourceEvent('ui://a/1', '<p>a</p>')] })}</>);
    await waitFor(() => expect(container.querySelector('iframe')).not.toBeNull());
  });

  // host stuck-chat investigation, 2026-09-27: each MCP-UI resource is its own card, so each gets
  // its own transcript slot, keyed by URI; a non-resource payload stays in the shared slot.
  it('keys each MCP-UI resource into its own slot by URI', () => {
    registerMcpUiSurfaceRenderer({ sandboxProxyUrl: SANDBOX_URL });

    expect(extEventSlot({ name: MCP_UI_EXT_EVENT_NAME, data: resourceEvent('ui://consumer/ask-choice/1', '<p>a</p>') })).toBe('mcp-ui:ui://consumer/ask-choice/1');
    expect(extEventSlot({ name: MCP_UI_EXT_EVENT_NAME, data: { not: 'a resource' } })).toBe('mcp-ui');
    expect(mcpUiSurfaceSlotKey({ data: resourceEvent('ui://x/2', '<p>b</p>') })).toBe('ui://x/2');
  });

  it('can claim a different name for a host multiplexing two streams', () => {
    registerMcpUiSurfaceRenderer({ sandboxProxyUrl: SANDBOX_URL, name: 'mcp-ui-secondary' });
    expect(getExtEventRenderer({ name: 'mcp-ui-secondary' })).toBeTypeOf('function');
    expect(getExtEventRenderer({ name: MCP_UI_EXT_EVENT_NAME })).toBeUndefined();
  });
});

it('replaces the expired question with the restored view instead of applying the old tool result to it', async () => {
  const info = { exchangeId: 'exchange-old', runId: 'run-1', toolId: 'save' };
  const original = resourceEvent('ui://old', '<h1>Old question</h1>', { [SURFACE_EXCHANGE_META]: info });
  const restored = resourceEvent('ui://new', '<h1>New question</h1>');
  const restore = vi.fn<RecoverableMcpUiToolCaller['restore']>(async ({ onSurface }) => {
    onSurface({ channel: 'mcp-ui', payload: { resource: restored, surfaceExchange: { ...info, exchangeId: 'exchange-new' } } });
  });
  const onToolCall: RecoverableMcpUiToolCaller = Object.assign(async () => ({}), { restore, answer: async () => ({ delivered: true }) });
  const view = renderWithChatSurfaces(<McpUiSurfaceCard {...BASE_PROPS} events={[original]} onToolCall={onToolCall}
    call={{ name: 'save', input: { title: 'Old question' }, result: { content: 'expired', isError: true } }} />);
  const frame = await view.findByTitle('New question');
  expect(frame.getAttribute('srcdoc')).toBe('<h1>New question</h1>');
  expect(frame.getAttribute('data-tool')).toBe('ui://new');
  expect(view.queryByText('This question expired')).toBeNull();
  expect(view.queryByTitle('Old question')).toBeNull();
  expect(restore.mock.calls).toEqual([[{ ...info, signal: expect.any(AbortSignal), onSurface: expect.any(Function) }]]);
});
