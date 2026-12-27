import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ChatMessage } from '../../../core/index.js';
import { MessageList } from '../MessageList.js';
import { projectAcceptedInputMessages } from '../../../core/accepted-input.js';

const messages: ChatMessage[] = [
  { id: '1', role: 'user', content: 'hi' },
  { id: '2', role: 'assistant', content: 'hello back', runStatus: 'succeeded' },
];

describe('MessageList', () => {
  it('shows and clears the notice on the affected assistant reply', () => {
    const view = render(<MessageList messages={messages} messageNotices={{ '2': 'Reply not saved.' }} />);
    expect(screen.getByText('Reply not saved.').closest('[data-message-id]')).toHaveAttribute('data-message-id', '2');
    view.rerender(<MessageList messages={messages} />);
    expect(screen.queryByText('Reply not saved.')).toBeNull();
  });

  it('shows a host notice on the one user message it names, until the host removes it', () => {
    const view = render(<MessageList messages={messages} messageNotices={{ '1': 'Not saved.' }} />);
    expect(screen.getByText('Not saved.')).toHaveAttribute('role', 'status');
    expect(screen.getByText('Not saved.').closest('[data-message-id]')).toHaveAttribute('data-message-id', '1');
    view.rerender(<MessageList messages={messages} messageNotices={{}} />);
    expect(screen.queryByText('Not saved.')).toBeNull();
  });

  it('shows a repeated host access status once per conversation, including after replay', () => {
    const note = 'This agent has full access to this computer.';
    const turns: ChatMessage[] = ['first', 'second'].map(id => ({ id, role: 'assistant', content: `Reply ${id}`,
      runStatus: 'succeeded', events: [{ kind: 'status', label: 'full_cli_access', detail: note },
        { kind: 'text', text: `Reply ${id}` }] }));
    const view = render(<MessageList messages={turns} />);
    expect(screen.getAllByText(note)).toHaveLength(1);
    expect(screen.getByText(note)).toHaveAttribute('role', 'status');
    expect(screen.getByText('Reply first')).not.toHaveTextContent(note);
    view.rerender(<MessageList messages={[...turns]} />);
    expect(screen.getAllByText(note)).toHaveLength(1);
    view.rerender(<MessageList messages={[{ ...turns[0]!, id: 'other-conversation' }]} />);
    expect(screen.getAllByText(note)).toHaveLength(1);
  });

  it('shows separately queued user inputs consecutively before their one shared reply', () => {
    const combined: ChatMessage = { id: 'queued', role: 'user', content: 'first\n\nsecond', events: [
      { kind: 'ext', name: 'user_message', data: { id: 'first', text: 'first' } },
      { kind: 'ext', name: 'user_message', data: { id: 'second', text: 'second' } },
    ] };
    const { container } = render(<MessageList messages={[combined, { id: 'answer', role: 'assistant', content: 'Both addressed', runStatus: 'succeeded' }]} />);
    expect([...container.querySelectorAll('[data-message-id]')].map(row => row.getAttribute('data-message-id')))
      .toEqual(['first', 'second', 'answer']);
    expect(container.querySelectorAll('.jini-message-assistant')).toHaveLength(1);
  });

  it('renders every message in order', () => {
    render(<MessageList messages={messages} />);
    expect(screen.getByText('hi')).toBeInTheDocument();
    expect(screen.getByText('hello back')).toBeInTheDocument();
  });

  it('tags the transcript container for agent inspection', () => {
    const { container } = render(<MessageList messages={messages} />);
    const el = container.querySelector('[data-agent-element="chat-transcript"]');
    expect(el).toHaveAttribute('data-agent-role', 'list');
    expect(el).toHaveAttribute('data-agent-label', 'The conversation transcript, oldest message first');
  });

  it('marks only the last message as streaming while isStreaming is true', () => {
    const streamingMessages: ChatMessage[] = [
      { id: '1', role: 'assistant', content: '', runStatus: 'running', events: [{ kind: 'tool_use', id: 't1', name: 'Bash', input: {} }] },
      { id: '2', role: 'assistant', content: '', runStatus: 'running', events: [{ kind: 'tool_use', id: 't2', name: 'Bash', input: {} }] },
    ];
    render(<MessageList messages={streamingMessages} isStreaming />);
    // Both render a Bash tool card; only the last (id: '2') is "running" (spinner) — the
    // first, non-last message resolves to runStreaming=false so its unresolved
    // tool renders as an error state instead of a spinner.
    const runningBadges = screen.getAllByTitle('Running');
    expect(runningBadges).toHaveLength(1);
  });

  it('calls onScrolled once after an auto-scroll driven by scrollIntent', () => {
    const onScrolled = vi.fn();
    render(<MessageList messages={messages} scrollIntent onScrolled={onScrolled} />);
    expect(onScrolled).toHaveBeenCalledTimes(1);
  });

  it('does not scroll (or call onScrolled) when scrollIntent is false', () => {
    const onScrolled = vi.fn();
    render(<MessageList messages={messages} scrollIntent={false} onScrolled={onScrolled} />);
    expect(onScrolled).not.toHaveBeenCalled();
  });

  it('does not yank the view back down when a new scrollIntent event (e.g. a streaming tool-call chunk) arrives while the user has scrolled up to read history', () => {
    // Reproduces the owner-reported bug: "whenever it's on and the chat's going, and I'm scrolling
    // up to try to find messages, whenever a new line comes in — like 'searching tools' — it forces
    // me to the bottom." Every streaming event re-fires `useConversation`'s `applyRunToAssistantMessage`,
    // which sets `scrollIntent: true` unconditionally — this component must still refuse to move the
    // scroll position unless the user was actually pinned to the bottom when that event arrived.
    const onScrolled = vi.fn();
    const { container, rerender } = render(<MessageList messages={messages} scrollIntent={false} onScrolled={onScrolled} />);
    const el = container.querySelector('.jini-message-list') as HTMLDivElement;

    // A genuinely overflowing container (clientHeight < scrollHeight), so "scrolled to 0" is
    // distinguishable from "at the bottom".
    Object.defineProperty(el, 'scrollHeight', { value: 300, configurable: true });
    Object.defineProperty(el, 'clientHeight', { value: 100, configurable: true });

    // The user scrolls up to read earlier history.
    el.scrollTop = 200;
    fireEvent.wheel(el, { deltaY: -200 });
    el.scrollTop = 0;
    fireEvent.scroll(el);

    // A new streaming chunk lands: `messages` changes identity and `scrollIntent` flips true again,
    // exactly like a live tool-call status update reconciling onto the streaming assistant message.
    const streamedMessages: ChatMessage[] = [...messages, { id: '3', role: 'assistant', content: 'searching tools…', runStatus: 'running' }];
    rerender(<MessageList messages={streamedMessages} scrollIntent onScrolled={onScrolled} />);

    expect(el.scrollTop).toBe(0);
  });

  describe('re-sticking to the bottom when the user starts a new turn', () => {
    // Owner-reported ("Chat auto-scroll still sticks"): a user who scrolled up to read history and
    // then SENT a message stayed parked up there — the sticky-follow gate above, correct for
    // streamed chatter, also swallowed the user's own send. A send is an explicit "I am here now".
    function scrolledUpList(initial: ChatMessage[]) {
      const view = render(<MessageList messages={initial} scrollIntent={false} />);
      const el = view.container.querySelector('.jini-message-list') as HTMLDivElement;
      Object.defineProperty(el, 'scrollHeight', { value: 300, configurable: true });
      Object.defineProperty(el, 'clientHeight', { value: 100, configurable: true });
      el.scrollTop = 200;
      fireEvent.wheel(el, { deltaY: -200 });
      el.scrollTop = 0;
      fireEvent.scroll(el);
      return { ...view, el };
    }

    it('scrolls back to the bottom when the user sends a message while scrolled up', () => {
      const { el, rerender } = scrolledUpList(messages);
      const sent: ChatMessage[] = [
        ...messages,
        { id: '3', role: 'user', content: 'next question' },
        { id: '4', role: 'assistant', content: '', runStatus: 'queued' },
      ];
      rerender(<MessageList messages={sent} scrollIntent />);
      expect(el.scrollTop).toBe(300);
    });

    it('scrolls back to the bottom when a retry restarts an existing assistant turn', () => {
      const { el, rerender } = scrolledUpList(messages);
      const retried: ChatMessage[] = [messages[0]!, { id: '2', role: 'assistant', content: '', runStatus: 'queued' }];
      rerender(<MessageList messages={retried} scrollIntent />);
      expect(el.scrollTop).toBe(300);
    });

    it('stays put when only an assistant message streams in', () => {
      const { el, rerender } = scrolledUpList([...messages, { id: '3', role: 'user', content: 'q' }, { id: '4', role: 'assistant', content: '', runStatus: 'queued' }]);
      rerender(<MessageList messages={[...messages, { id: '3', role: 'user', content: 'q' }, { id: '4', role: 'assistant', content: 'partial', runStatus: 'running' }]} scrollIntent />);
      expect(el.scrollTop).toBe(0);
    });
  });

  describe('re-sticking to the bottom when a message ROW grows after mount', () => {
    // Reproduces the MCP-UI clipping bug: a confirmation surface mounts small (its
    // `preferredFrameSize`/`DEFAULT_INITIAL_HEIGHT` guess), the one-shot `scrollIntent` effect scrolls
    // to that (small) bottom, and only THEN does the surface report its real, taller content height
    // asynchronously via `ui/notifications/size-changed` — entirely inside `McpUiHost`'s own state,
    // with no accompanying `messages` change to re-trigger the effect above. Without a second,
    // content-size-driven scroll mechanism, the surface's action buttons (or the assistant's next
    // reply) end up below the stale "bottom" with nothing to bring them into view.
    const originalResizeObserver = globalThis.ResizeObserver;

    afterEach(() => {
      globalThis.ResizeObserver = originalResizeObserver;
    });

    function installFakeResizeObserver(): () => void {
      const callbacks: Array<() => void> = [];
      class FakeResizeObserver {
        constructor(cb: () => void) {
          callbacks.push(cb);
        }
        observe() {}
        disconnect() {}
      }
      globalThis.ResizeObserver = FakeResizeObserver as unknown as typeof ResizeObserver;
      return () => {
        for (const cb of callbacks) cb();
      };
    }

    it('scrolls to the new bottom when a message row grows with no messages change, if the transcript was at the bottom', () => {
      const fireResize = installFakeResizeObserver();
      const { container } = render(<MessageList messages={messages} scrollIntent onScrolled={() => {}} />);
      const el = container.querySelector('.jini-message-list') as HTMLDivElement;

      // The one-shot scrollIntent effect already ran against the transcript's ORIGINAL height.
      // `clientHeight` smaller than `scrollHeight` — a genuinely overflowing, scrollable container.
      Object.defineProperty(el, 'scrollHeight', { value: 300, configurable: true });
      Object.defineProperty(el, 'clientHeight', { value: 100, configurable: true });
      el.scrollTop = 200;

      // A message row (e.g. one hosting an McpUiHost iframe) grows well after mount — no `messages`
      // prop change accompanies it, exactly as `McpUiHost`'s async size report behaves.
      Object.defineProperty(el, 'scrollHeight', { value: 600, configurable: true });
      fireResize();

      expect(el.scrollTop).toBe(600);
    });

    // Regression (demo dry-run 2026-10-05): after a run with several tool calls the final reply sat
    // below the fold. A programmatic scroll's `scroll` event is dispatched a frame later; when more
    // streamed rows landed in between, the handler saw "not at the bottom" and unstuck the
    // transcript for the rest of the run, though the user never scrolled.
    it('stays stuck to the bottom when a late scroll event reports a position the content outgrew', () => {
      installFakeResizeObserver();
      const { container, rerender } = render(<MessageList messages={messages} scrollIntent onScrolled={() => {}} />);
      const el = container.querySelector('.jini-message-list') as HTMLDivElement;
      Object.defineProperty(el, 'scrollHeight', { value: 300, configurable: true });
      Object.defineProperty(el, 'clientHeight', { value: 100, configurable: true });
      el.scrollTop = 200;
      el.dispatchEvent(new Event('scroll'));

      // More tool rows stream in before the scroll event from the last auto-scroll is delivered.
      Object.defineProperty(el, 'scrollHeight', { value: 500, configurable: true });
      el.dispatchEvent(new Event('scroll'));

      rerender(<MessageList messages={[...messages, { id: '3', role: 'assistant', content: 'final reply', runStatus: 'running' }]} scrollIntent onScrolled={() => {}} />);
      expect(el.scrollTop).toBe(500);
    });

    it('does NOT yank the view back down when the user had scrolled up to read history', () => {
      const fireResize = installFakeResizeObserver();
      const { container } = render(<MessageList messages={messages} scrollIntent onScrolled={() => {}} />);
      const el = container.querySelector('.jini-message-list') as HTMLDivElement;

      // `clientHeight` deliberately smaller than `scrollHeight` — an actually-overflowing
      // container, so scrolling to 0 is genuinely distinguishable from "at the bottom" (with no
      // overflow at all, top and bottom are the same position and this test would prove nothing).
      Object.defineProperty(el, 'scrollHeight', { value: 300, configurable: true });
      Object.defineProperty(el, 'clientHeight', { value: 100, configurable: true });
      el.scrollTop = 200;

      // The user scrolls away from the bottom to read earlier history.
      fireEvent.wheel(el, { deltaY: -200 });
      el.scrollTop = 0;
      fireEvent.scroll(el);

      // Some unrelated row grows.
      Object.defineProperty(el, 'scrollHeight', { value: 600, configurable: true });
      fireResize();

      expect(el.scrollTop).toBe(0);
    });
  });

  it('marks the active question-form message interactive and routes submit with its message id', () => {
    const withForm: ChatMessage[] = [{ id: 'a1', role: 'assistant', content: '<question-form id="q" title="T">\n{"questions":[{"id":"x","label":"X","type":"text"}]}\n</question-form>', runStatus: 'running' }];
    const onSubmit = vi.fn();
    render(<MessageList messages={withForm} activeQuestionFormMessageId="a1" onQuestionFormSubmit={onSubmit} />);
    expect(screen.getByText('T')).toBeInTheDocument();
  });

  it('actually invokes the per-message onQuestionFormSubmit wrapper with the owning message id when the form is submitted', async () => {
    const withForm: ChatMessage[] = [
      { id: 'a1', role: 'assistant', content: '<question-form id="q" title="T">\n{"questions":[{"id":"x","label":"X","type":"text"}]}\n</question-form>', runStatus: 'running' },
    ];
    const onSubmit = vi.fn();
    render(<MessageList messages={withForm} activeQuestionFormMessageId="a1" onQuestionFormSubmit={onSubmit} />);
    await userEvent.type(screen.getByRole('textbox'), 'my answer');
    await userEvent.click(screen.getByRole('button', { name: 'Continue' }));
    expect(onSubmit).toHaveBeenCalledWith('a1', expect.any(String), expect.objectContaining({ x: 'my answer' }));
  });

  it('forwards questionFormSubmittedAnswersByMessageId for the message that has a recorded submission', () => {
    const withForm: ChatMessage[] = [
      { id: 'a1', role: 'assistant', content: '<question-form id="q" title="T">\n{"questions":[{"id":"x","label":"X","type":"text"}]}\n</question-form>', runStatus: 'succeeded' },
    ];
    render(<MessageList messages={withForm} questionFormSubmittedAnswersByMessageId={{ a1: { x: 'already answered' } }} />);
    expect(screen.getByDisplayValue('already answered')).toBeInTheDocument();
  });

  it('forwards projectFileNames and onRequestOpenFile down to MessageRow/ToolCard', async () => {
    const withTool: ChatMessage[] = [
      {
        id: 'a2',
        role: 'assistant',
        content: '',
        events: [
          { kind: 'tool_use', id: 't1', name: 'Read', input: { file_path: 'known.txt' } },
          { kind: 'tool_result', toolUseId: 't1', content: 'contents', isError: false },
        ],
        runStatus: 'succeeded',
      },
    ];
    const onRequestOpenFile = vi.fn();
    render(<MessageList messages={withTool} projectFileNames={new Set(['known.txt'])} onRequestOpenFile={onRequestOpenFile} />);
    // fc592b9f mounts tool details on expansion; opening a file starts by opening its card.
    expect(screen.queryByRole('button', { name: 'Open' })).toBeNull();
    const readButton = screen.getByRole('button', { name: 'Read known.txt' });
    expect(readButton).toHaveAttribute('aria-expanded', 'false');
    await userEvent.click(readButton);
    expect(readButton).toHaveAttribute('aria-expanded', 'true');
    const openButton = screen.getByRole('button', { name: 'Open' });
    await userEvent.click(openButton);
    expect(onRequestOpenFile).toHaveBeenCalledWith('known.txt');
  });

  it('forwards a custom renderAttachment down to MessageRow for user-message attachment chips', () => {
    const withAttachment: ChatMessage[] = [{ id: 'u1', role: 'user', content: 'see attached', attachments: [{ path: '/a.png', name: 'a.png', kind: 'image' }] }];
    render(<MessageList messages={withAttachment} renderAttachment={(a) => <span data-testid="custom-chip">{a.name.toUpperCase()}</span>} />);
    expect(screen.getByTestId('custom-chip')).toHaveTextContent('A.PNG');
  });

  describe('pendingPrompt', () => {
    // Regression coverage for the queued-turn strip's move from a banner bolted above the
    // composer (ChatPane's old `ChatPaneQueuedPrompt`) into the transcript itself, as the newest
    // entry — matching Claude Code/ChatGPT's own pending-turn UX.
    it('renders nothing when nothing is queued', () => {
      render(<MessageList messages={messages} pendingPrompt={null} />);
      expect(screen.queryByTestId('chat-pane-queued')).not.toBeInTheDocument();
    });

    it('renders the queued text as the newest transcript entry, after every real message', () => {
      const { container } = render(<MessageList messages={messages} pendingPrompt={{ text: 'third turn', onCancel: () => {} }} />);
      const el = container.querySelector('.jini-message-list') as HTMLDivElement;
      expect(el.lastElementChild).toHaveAttribute('data-testid', 'chat-pane-queued');
      expect(screen.getByText('third turn')).toBeInTheDocument();
      const queued = screen.getByTestId('chat-pane-queued');
      expect(queued).toHaveClass('jini-message', 'jini-message-user');
      expect(within(queued).getByText('Queued')).toBeVisible();
      expect(within(queued).getByText('Queued').closest('.jini-message-content')).toHaveTextContent('third turn');
    });

    it('invokes onCancel from the transcript entry\'s own cancel affordance', async () => {
      const onCancel = vi.fn();
      render(<MessageList messages={messages} pendingPrompt={{ text: 'third turn', onCancel }} />);
      await userEvent.click(screen.getByRole('button', { name: 'Remove queued message' }));
      expect(onCancel).toHaveBeenCalledTimes(1);
    });

    it('routes each action to its own input and forwards injected queued-message hooks', async () => {
      const onSendNow = [vi.fn(), vi.fn()];
      const onCancel = [vi.fn(), vi.fn()];
      const useAttachmentGalleryHook = vi.fn(() => ({ opened: null, open: vi.fn(), close: vi.fn(), navigation: undefined }));
      render(<MessageList messages={messages} useTHook={() => key => `translated:${key}`}
        useAttachmentGalleryHook={useAttachmentGalleryHook} pendingPrompts={['first', 'second'].map((text, index) => ({
          id: text, text, onCancel: onCancel[index]!, onSendNow: onSendNow[index]!,
        }))} />);
      const queued = screen.getAllByTestId('chat-pane-queued');
      expect(queued.map(row => within(row).getByRole('status').textContent)).toEqual(['translated:Queued', 'translated:Queued']);
      await userEvent.click(within(queued[1]!).getByRole('button', { name: 'translated:Send now' }));
      await userEvent.click(within(queued[0]!).getByRole('button', { name: 'translated:Remove queued message' }));
      expect(onSendNow[1]).toHaveBeenCalledTimes(1);
      expect(onCancel[0]).toHaveBeenCalledTimes(1);
      expect(onSendNow[0]).not.toHaveBeenCalled();
      expect(onCancel[1]).not.toHaveBeenCalled();
      expect(useAttachmentGalleryHook).toHaveBeenCalledWith({ attachments: [] });
    });

    it('never mints a message id or writes the pending turn into the messages array it was given', () => {
      // `pendingPrompt` is pane-local queue state, not a `ChatMessage` — asserting there is no
      // `data-message-id` on the queued row (unlike every real MessageRow) is what actually proves
      // it never got treated as one; a fabricated id here could collide with a real persisted
      // message once the turn is actually sent.
      const { container } = render(<MessageList messages={messages} pendingPrompt={{ text: 'third turn', onCancel: () => {} }} />);
      const queuedEl = screen.getByTestId('chat-pane-queued');
      expect(queuedEl).not.toHaveAttribute('data-message-id');
      expect(container.querySelectorAll('[data-message-id]')).toHaveLength(messages.length);
    });
  });
});

it('projects persisted accepted inputs as distinct user rows and keeps each redaction signal on its own receipt', () => {
  const inputs = [
    { id: 'input-1', text: 'safe first message', attachments: [] },
    { id: 'input-2', text: 'second [token removed]', attachments: [], secretRedaction: { secretRedacted: true as const, count: 1 } },
  ];
  const combined: ChatMessage = { id: 'combined', role: 'user', content: 'safe first message\n\nsecond [token removed]',
    secretRedaction: { secretRedacted: true, count: 1 },
    events: inputs.map(input => ({ kind: 'ext', name: 'user_message', data: input })),
  };
  expect(projectAcceptedInputMessages({ messages: [combined] }).map(message => message.secretRedaction)).toEqual([
    undefined, { secretRedacted: true, count: 1 },
  ]);
  const { container } = render(<MessageList messages={[combined]} />);
  const rows = container.querySelectorAll('[data-message-id]');
  expect([...rows].map(row => row.getAttribute('data-message-id'))).toEqual(['input-1', 'input-2']);
  expect(rows[0]).toHaveTextContent('safe first message');
  expect(rows[1]).toHaveTextContent('second [token removed]');
  expect(combined.content).toBe('safe first message\n\nsecond [token removed]');
});

it('retains files on the final bubble when loading older queue receipts without per-input attachment metadata', () => {
  const image = { path: 'attachment:legacy', name: 'legacy.png', kind: 'image' as const };
  const message: ChatMessage = { id: 'old-turn', role: 'user', content: 'first\n\nsecond', attachments: [image], events: [
    { kind: 'ext', name: 'user_message', data: { id: 'old-1', text: 'first' } },
    { kind: 'ext', name: 'user_message', data: { id: 'old-2', text: 'second' } },
  ] };
  render(<MessageList messages={[message]} />);
  expect(screen.getByText('first').closest('[data-message-id]')!.querySelector('.jini-message-attachment-chip')).toBeNull();
  expect(screen.getByText('second').closest('[data-message-id]')!.querySelector('[aria-label="Open legacy.png"]')).toBeInTheDocument();
});
