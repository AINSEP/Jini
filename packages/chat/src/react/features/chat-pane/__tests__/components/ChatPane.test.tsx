import { createRef } from 'react';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { renderWithChatSurfaces } from '../../../../__tests__/fake-chat-surfaces.js';
import { hostChatSurfaces } from '../../../../__tests__/host-chat-surfaces.js';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import type { ChatMessage } from '@jini-ai/chat';
import { FILE_SYSTEM_READ_ERROR_MESSAGE } from '@jini-ai/ui';
import { createFakeChatTransport } from '../../../../hooks/testing/fake-transport.js';
import { createRecordingReporter } from '@jini-ai/core/errors/testing';
import type { ErrorReporter } from '@jini-ai/core/errors/reporter';
import { ChatPane } from '../../components/ChatPane.js';
import { useChatPane, type UseChatPaneResult } from '../../hooks/useChatPane.hooks.js';
import { createTypedAnswerPoster } from '../../create-typed-answer-poster.js';
import { CHAT_PANE_STYLES } from '../../styles.js';
import type { ChatPaneActivity, ChatPaneAgent, ChatPaneComposerHandle, ChatPaneRunContextInput, DeliverTypedAnswer } from '../../types.js';

const agents: ChatPaneAgent[] = [{
  id: 'codex',
  name: 'Codex CLI',
  available: true,
  models: [{ id: 'gpt-5.6-terra', label: 'GPT-5.6-Terra' }],
  reasoningOptions: [{ id: 'medium', label: 'Medium' }],
}];

const welcome: ChatMessage = {
  id: 'welcome',
  role: 'assistant',
  content: 'Welcome to Jini.',
  runStatus: 'succeeded',
  createdAt: 1,
};

describe('ChatPane', () => {
  it('renders host actions beside Copy for earlier and latest replies', () => {
    const renderMessageActions = (message: ChatMessage) => <button>Mark {message.id} successful</button>;
    renderWithChatSurfaces(<ChatPane transport={createFakeChatTransport()} agents={agents}
      initialMessages={[welcome, { ...welcome, id: 'latest', content: 'Another reply.' }]}
      renderMessageActions={renderMessageActions} />);

    for (const id of ['welcome', 'latest']) {
      const action = screen.getByRole('button', { name: `Mark ${id} successful` });
      expect(within(action.parentElement!).getByRole('button', { name: 'Copy message' })).toBeInTheDocument();
      expect(action.closest('[data-message-id]')).toHaveAttribute('data-message-id', id);
    }
  });

  it('binds the host fork handler to this conversation and hides it until the conversation exists', async () => {
    const onForkFromMessage = vi.fn();
    const { rerender } = renderWithChatSurfaces(<ChatPane transport={createFakeChatTransport()} agents={agents}
      initialMessages={[welcome]} conversationId={null} onForkFromMessage={onForkFromMessage} />);
    expect(screen.queryByRole('button', { name: 'Start a new chat that remembers this one' })).not.toBeInTheDocument();

    rerender(<ChatPane transport={createFakeChatTransport()} agents={agents}
      initialMessages={[welcome]} conversationId="chat-7" onForkFromMessage={onForkFromMessage} />);
    await userEvent.click(await screen.findByRole('button', { name: 'Start a new chat that remembers this one' }));
    expect(onForkFromMessage).toHaveBeenCalledExactlyOnceWith({ messageId: 'welcome', sessionId: 'chat-7' });
  });

  it('keeps message actions alongside an actionable approval card', async () => {
    const onAnswer = vi.fn(async () => true);
    renderWithChatSurfaces(<ChatPane transport={createFakeChatTransport()} agents={agents}
      initialMessages={[welcome]}
      renderMessageActions={() => <button>Mark welcome successful</button>}
      approvalCardsByMessageId={{ welcome: [{
        card: { kind: 'batch', id: 'handoffs', items: [{ id: 'east', target: 'East gate handoff' }] },
        onAnswer,
      }] }} />);

    const action = screen.getByRole('button', { name: 'Mark welcome successful' });
    expect(within(action.parentElement!).getByRole('button', { name: 'Copy message' })).toBeInTheDocument();
    const card = screen.getByRole('group', { name: 'Review actions' });
    await userEvent.click(within(card).getByRole('button', { name: 'Approve all' }));
    expect(onAnswer).toHaveBeenCalledExactlyOnceWith({
      cardId: 'handoffs', answer: { kind: 'batch', decisions: [{ id: 'east', decision: 'allow' }] },
    });
  });

  it('enables Send with an off-list Claude default and sends the concrete picker model', async () => {
    const transport = createFakeChatTransport();
    const catalog = {
      models: [
        { id: 'opus', label: 'Opus', identityKind: 'alias' as const },
        { id: 'sonnet', label: 'Sonnet', identityKind: 'alias' as const },
        { id: 'claude-opus-5-5', label: 'Opus 5.5' },
      ],
      defaultSelectionId: 'opus[1m]',
      source: 'rpc' as const, freshness: 'fresh' as const, coverage: 'account' as const,
      fetchedAt: '2026-10-17T00:00:00.000Z', expiresAt: '2026-10-17T00:15:00.000Z', launchFingerprint: 'fixture',
    };
    const claude: ChatPaneAgent = {
      id: 'claude', name: 'Claude Code', available: true, models: catalog.models, modelCatalog: catalog,
      defaultModelResolution: { status: 'unresolved', selectionId: 'opus[1m]', reason: 'No concrete model evidence.' },
    };
    renderWithChatSurfaces(<ChatPane transport={transport} agents={[claude]} selection={{ agentId: 'claude' }}
      runContext={({ selection }) => ({ model: selection.model })} />);
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Hello Claude' } });
    expect(screen.getByRole('button', { name: 'Send' })).toBeEnabled();
    await userEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(transport.calls).toHaveLength(1));
    expect(transport.calls[0]?.input).toMatchObject({ agentId: 'claude', context: { model: 'claude-opus-5-5' } });
    act(() => transport.finish([]));
  });

  it('keeps the blocker in the Send title, not the footer, when the agent becomes unavailable', () => {
    const transport = createFakeChatTransport();
    const { rerender } = renderWithChatSurfaces(<ChatPane transport={transport} agents={agents} />);
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Keep my draft' } });
    rerender(<ChatPane transport={transport} agents={[{ ...agents[0]!, available: false }]} />);
    expect(screen.getByRole('textbox')).toHaveValue('Keep my draft');
    expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Send' })).toHaveAttribute('title', 'Choose an agent to send.');
    // The pane's own "no usable CLI" banner already says it, so there is no second notice and nothing in the footer.
    expect(screen.getByText('No usable CLI is selected.')).toBeInTheDocument();
    expect(screen.queryByText('Choose an agent to send.')).toBeNull();
    expect(transport.calls).toHaveLength(0);
  });

  it('shows an uploading notice and spinning chip, not footer text, until the upload finishes', async () => {
    const transport = createFakeChatTransport();
    let finish: (value: Array<{ path: string; name: string; kind: 'file' }>) => void = () => {};
    const uploadAttachments = vi.fn(() => new Promise<Array<{ path: string; name: string; kind: 'file' }>>((resolve) => { finish = resolve; }));
    renderWithChatSurfaces(<ChatPane transport={transport} agents={agents} uploadAttachments={uploadAttachments} />);
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'with a file' } });
    await userEvent.upload(screen.getByLabelText('Attach files', { selector: 'input' }), new File(['x'], 'a.txt', { type: 'text/plain' }));
    const notice = await screen.findByText('Attachment still uploading.');
    expect(notice.closest('.jini-chat-pane__blocker')!.querySelector('svg.jini-icon-spin')).not.toBeNull();
    expect(notice.closest('.jini-composer-footer')).toBeNull();
    expect(screen.getByTestId('attachment-uploading-chip')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled();
    await act(async () => finish([{ path: '/a.txt', name: 'a.txt', kind: 'file' }]));
    await waitFor(() => expect(screen.queryByText('Attachment still uploading.')).toBeNull());
    expect(screen.queryByTestId('attachment-uploading-chip')).toBeNull();
  });

  it('excludes workspace controls on the embed surface while retaining draft and send behavior', async () => {
    const transport = createFakeChatTransport();
    const upload = vi.fn(async () => []);
    renderWithChatSurfaces(<ChatPane variant="embed" transport={transport} agents={agents}
      workingDirectoryControlPlacement="composer" uploadAttachments={upload}
      leadingAccessory={<button>Admin context</button>}
      composerSlots={{ footerLeadingAccessory: <button>Admin tool</button>,
        discoveryGroups: [{ id: 'admin', label: 'Admin tools', items: [{ id: 'secret', label: 'Admin command', insertText: '/admin' }] }] }}
      emptyState={<p>Ask about this site.</p>} suggestions={['Find posts']} />);
    expect(screen.queryByRole('button', { name: /working directory/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /runtime|Codex|model|attach|context|discover|Admin/i })).toBeNull();
    expect(screen.getByText('Ask about this site.')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Find posts' }));
    expect(screen.getByRole('textbox')).toHaveValue('Find posts');
    expect(screen.getByRole('textbox')).toHaveFocus();
    expect(screen.getByRole('button', { name: 'Find posts' }).closest('.jini-message-list--empty')).not.toBeNull();
    expect(transport.calls).toHaveLength(0);
    await userEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(transport.calls).toHaveLength(1));
    expect(transport.calls[0]?.input.agentId).toBe('codex');
    expect(screen.queryByText('Ask about this site.')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Find posts' })).toBeNull();
    expect(upload).not.toHaveBeenCalled();
    act(() => transport.finish([]));
  });
  it('owns composer/conversation/send orchestration and forwards selection plus run context', async () => {
    const transport = createFakeChatTransport();
    const activities: ChatPaneActivity[] = [];
    renderWithChatSurfaces(
      <ChatPane
        title="Starter Site"
        transport={transport}
        agents={agents}
        initialMessages={[welcome]}
        initialSelection={{ agentId: '' }}
        placeholder="Ask Jini…"
        suggestions={['Inspect this project']}
        initialWorkingDirectory="examples/sample-projects/starter-site"
        runContext={({ selection, prompt, workingDirectory }) => ({
          project: 'starter-site',
          model: selection.model,
          reasoning: selection.reasoning,
          promptLength: prompt.length,
          workingDirectory,
        })}
        onActivityChange={(activity) => activities.push(activity)}
      />,
    );

    expect(screen.getByText('Welcome to Jini.')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Inspect this project' }));
    expect(screen.getByPlaceholderText('Ask Jini…')).toHaveValue('Inspect this project');
    await userEvent.click(screen.getByRole('button', { name: 'Send' }));

    await waitFor(() => expect(transport.calls).toHaveLength(1));
    expect(transport.calls[0]?.input).toMatchObject({
      agentId: 'codex',
      context: {
        project: 'starter-site',
        model: 'gpt-5.6-terra',
        reasoning: 'medium',
        promptLength: 20,
        workingDirectory: 'examples/sample-projects/starter-site',
      },
    });
    expect(screen.getAllByText('Inspect this project')).toHaveLength(2);
    expect(activities).toContain('queued');
    expect(activities).toContain('streaming');

    act(() => {
      transport.emit({ kind: 'text', text: 'Done.' });
      transport.finish([{ kind: 'text', text: 'Done.' }]);
    });
    expect(await screen.findByText('Done.')).toBeInTheDocument();
    await waitFor(() => expect(activities).toContain('ready'));
  });

  it('resolves placeholders to a single composer placeholder, taking over from placeholder', () => {
    // Wiring only — `useChatPaneComposerPlaceholder.test.tsx` owns the rotation/reduced-motion
    // behavior itself. This just proves `ChatPane` actually threads `placeholders` through.
    const transport = createFakeChatTransport();
    renderWithChatSurfaces(
      <ChatPane
        transport={transport}
        agents={agents}
        placeholder="Ask Jini…"
        placeholders={['Summarize this repo', 'Fix the failing test']}
      />,
    );
    expect(screen.getByPlaceholderText('Summarize this repo')).toBeInTheDocument();
    expect(screen.queryByPlaceholderText('Ask Jini…')).toBeNull();
  });

  it('supports controlled selection, static context, cancellation, reset, and host slots', async () => {
    const transport = createFakeChatTransport();
    const onSelectionChange = vi.fn();
    renderWithChatSurfaces(
      <ChatPane
        title="Controlled"
        transport={transport}
        agents={agents}
        selection={{ agentId: 'codex', model: 'gpt-5.6-terra', reasoning: 'medium' }}
        onSelectionChange={onSelectionChange}
        initialMessages={[welcome]}
        runContext={{ project: 'controlled' }}
        leadingAccessory={<span>Custom leading</span>}
        footer={<div>Custom footer</div>}
      />,
    );
    expect(screen.getByText('Custom leading')).toBeInTheDocument();
    expect(screen.getByText('Custom footer')).toBeInTheDocument();

    await userEvent.type(screen.getByPlaceholderText('Send a message…'), 'Run');
    await userEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(transport.calls).toHaveLength(1));
    expect(transport.calls[0]?.input.context).toEqual({ project: 'controlled' });

    await userEvent.click(screen.getByRole('button', { name: 'Stop run' }));
    await userEvent.click(screen.getByRole('button', { name: 'New thread' }));
    expect(screen.queryByText('Run')).not.toBeInTheDocument();
    expect(screen.getByText('Welcome to Jini.')).toBeInTheDocument();
  });

  it('fails closed with no available agent and surfaces transport errors', async () => {
    const unavailable = [{ id: 'missing', name: 'Missing', available: false }] satisfies ChatPaneAgent[];
    const transport = createFakeChatTransport();
    const { rerender } = renderWithChatSurfaces(
      <ChatPane
        title="Unavailable"
        transport={transport}
        agents={unavailable}
        header={<div>Custom header</div>}
      />,
    );
    expect(screen.getByText('Custom header')).toBeInTheDocument();
    expect(screen.getByText('No usable CLI is selected.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled();

    rerender(<ChatPane title="Failure" transport={transport} agents={agents} />);
    await userEvent.type(screen.getByPlaceholderText('Send a message…'), 'Fail');
    await userEvent.click(screen.getByRole('button', { name: 'Send' }));
    act(() => transport.fail(new Error('runtime failed')));
    expect(await screen.findByText('runtime failed')).toBeInTheDocument();
  });

  it('supports package defaults and host styling/composer extension props', () => {
    const transport = createFakeChatTransport();
    renderWithChatSurfaces(
      <ChatPane
        transport={transport}
        agents={agents}
        conversationId="conversation-1"
        initialDraft="Initial draft"
        workingDirectory={null}
        projectFileNames={new Set(['index.ts'])}
        composerSlots={{ mentionSources: [] }}
        onRescanAgents={() => {}}
        className="host-position"
        style={{ minHeight: 400 }}
        disabled
      />,
    );
    expect(screen.getByRole('heading', { name: 'Chat' })).toBeInTheDocument();
    expect(screen.getByPlaceholderText('Send a message…')).toHaveValue('Initial draft');
    expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled();
    expect(screen.getByRole('heading', { name: 'Chat' }).closest('section'))
      .toHaveClass('jini-chat-pane--workspace', 'host-position');
    expect(screen.getByRole('heading', { name: 'Chat' }).closest('section'))
      .toHaveStyle({ minHeight: '400px' });
  });

  // Owner decision 2026-11-21 (reverses 2026-10-08): another website's link opens in a new tab,
  // wherever in the pane it sits, but the owner's own site/admin link is left to navigate in place.
  it('opens a host-rendered card link to another website in a new tab and leaves an own link alone', () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    try {
      renderWithChatSurfaces(
        <div onClick={(event) => event.preventDefault()}>
          <ChatPane
            transport={createFakeChatTransport()}
            agents={agents}
            header={<><a href="https://example.com/docs">other card link</a><a href="/admin/pages/x">own card link</a></>}
          />
        </div>,
      );
      fireEvent.click(screen.getByText('own card link'));
      expect(open).not.toHaveBeenCalled();
      fireEvent.click(screen.getByText('other card link'));
      expect(open).toHaveBeenCalledWith('https://example.com/docs', '_blank', 'noopener,noreferrer');
    } finally {
      open.mockRestore();
    }
  });

  it('owns file picking/upload staging and forwards uploaded attachments on send', async () => {
    const transport = createFakeChatTransport();
    const uploaded = {
      path: '/tmp/reference.png',
      name: 'reference.png',
      kind: 'image' as const,
    };
    const uploadAttachments = vi.fn(async () => [uploaded]);
    renderWithChatSurfaces(
      <ChatPane
        transport={transport}
        agents={agents}
        uploadAttachments={uploadAttachments}
        attachmentAccept="image/*"
      />,
    );

    const file = new File(['image bytes'], 'reference.png', { type: 'image/png' });
    await userEvent.upload(screen.getByLabelText('Attach files', { selector: 'input' }), file);
    await waitFor(() => expect(uploadAttachments).toHaveBeenCalledWith(
      [file],
      expect.objectContaining({
        signal: expect.any(AbortSignal),
        batchId: expect.any(String),
      }),
    ));
    expect(screen.getByText('reference.png')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled();
    await userEvent.type(screen.getByRole('textbox'), '  {Enter}');
    expect(transport.calls).toHaveLength(0);

    await userEvent.type(screen.getByPlaceholderText('Send a message…'), 'Use this reference');
    await userEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(transport.calls).toHaveLength(1));
    expect(transport.calls[0]?.input.attachments).toEqual([uploaded]);
  });

  it('passes the attachment description to the attach button', () => {
    renderWithChatSurfaces(
      <ChatPane
        transport={createFakeChatTransport()}
        agents={agents}
        uploadAttachments={vi.fn(async () => [])}
        attachmentDescription="Images up to 5 MB"
      />,
    );
    expect(screen.getByRole('button', { name: 'Attach files' })).toHaveAccessibleDescription('Images up to 5 MB');
  });

  it('accepts file drops across the composer area and ignores non-file drags', async () => {
    const transport = createFakeChatTransport();
    const uploadAttachments = vi.fn(async (files: File[]) => files.map((file) => ({
      path: `/tmp/${file.name}`,
      name: file.name,
      kind: 'file' as const,
    })));
    renderWithChatSurfaces(
      <ChatPane
        transport={transport}
        agents={agents}
        uploadAttachments={uploadAttachments}
        initialWorkingDirectory="/work/project"
      />,
    );
    const target = screen.getByTestId('chat-pane-file-drop-target');
    const textTransfer = {
      types: ['text/plain'],
      items: [],
      files: [],
      dropEffect: 'none',
    };
    fireEvent.dragEnter(target, { dataTransfer: textTransfer });
    expect(target).not.toHaveClass('is-dragging-files');

    const file = new File(['drop content'], 'dropped.txt', { type: 'text/plain' });
    const fileTransfer = {
      types: ['Files'],
      items: [],
      files: [file],
      dropEffect: 'none',
    };
    fireEvent.dragEnter(target, { dataTransfer: fileTransfer });
    expect(target).toHaveClass('is-dragging-files');
    expect(screen.getByRole('status')).toHaveTextContent('Drop files to attach');
    fireEvent.dragOver(target, { dataTransfer: fileTransfer });
    expect(fileTransfer.dropEffect).toBe('copy');
    fireEvent.drop(target, { dataTransfer: fileTransfer });

    await waitFor(() => expect(uploadAttachments).toHaveBeenCalledWith(
      [file],
      expect.objectContaining({
        signal: expect.any(AbortSignal),
        batchId: expect.any(String),
      }),
    ));
    expect(target).not.toHaveClass('is-dragging-files');
    expect(await screen.findByText('dropped.txt')).toBeInTheDocument();
  });

  it('stages attach-button, dropped and pasted files while a run streams and sends them with the next message', async () => {
    const transport = createFakeChatTransport();
    const uploadAttachments = vi.fn(async (files: File[]) => files.map((file) => ({
      path: `/tmp/${file.name}`,
      name: file.name,
      kind: 'file' as const,
    })));
    renderWithChatSurfaces(<ChatPane transport={transport} agents={agents} uploadAttachments={uploadAttachments} />);

    await userEvent.type(screen.getByPlaceholderText('Send a message…'), 'Run');
    await userEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(transport.calls).toHaveLength(1));
    expect(screen.getByRole('button', { name: 'Stop run' })).toBeEnabled();
    // Send behavior while running is unchanged: an empty draft shows only Stop.
    expect(screen.queryByRole('button', { name: 'Send' })).toBeNull();

    expect(screen.getByRole('button', { name: 'Attach files' })).toBeEnabled();
    expect(screen.getByTestId('composer-attachment-input')).toBeEnabled();

    const target = screen.getByTestId('chat-pane-file-drop-target');
    const dropped = new File(['drop content'], 'dropped.txt', { type: 'text/plain' });
    const fileTransfer = { types: ['Files'], items: [], files: [dropped], dropEffect: 'none' };
    fireEvent.dragEnter(target, { dataTransfer: fileTransfer });
    expect(target).toHaveClass('is-dragging-files');
    fireEvent.dragOver(target, { dataTransfer: fileTransfer });
    expect(fileTransfer.dropEffect).toBe('copy');
    fireEvent.drop(target, { dataTransfer: fileTransfer });
    expect(await screen.findByText('dropped.txt')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Attach files' })).toBeEnabled());

    const pasted = new File(['png'], 'pasted.png', { type: 'image/png' });
    fireEvent.paste(screen.getByPlaceholderText('Send a message…'), { clipboardData: { files: [pasted] } });
    expect(await screen.findByText('pasted.png')).toBeInTheDocument();
    expect(uploadAttachments.mock.calls.map(([files]) => files)).toEqual([[dropped], [pasted]]);
    expect(transport.calls).toHaveLength(1);

    await userEvent.type(screen.getByPlaceholderText('Send a message…'), 'Use these');
    await userEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect(transport.calls).toHaveLength(1);
    act(() => transport.finish([]));
    await waitFor(() => expect(transport.calls).toHaveLength(2));
    expect(transport.calls[1]?.input.attachments).toEqual([
      { path: '/tmp/dropped.txt', name: 'dropped.txt', kind: 'file' },
      { path: '/tmp/pasted.png', name: 'pasted.png', kind: 'file' },
    ]);
    act(() => transport.finish([]));
  });

  it('owns the package working-directory picker and delegates only native I/O plus changes', async () => {
    const transport = createFakeChatTransport();
    const onChangeWorkingDirectory = vi.fn();
    const workingDirectoryAccess = {
      pickWorkingDirectory: vi.fn(async () => '/Users/test/selected'),
      recentDirectories: vi.fn(async () => ['/Users/test/previous']),
      directoryExists: vi.fn(async () => true),
    };
    renderWithChatSurfaces(
      <ChatPane
        transport={transport}
        agents={agents}
        initialWorkingDirectory="/Users/test/current"
        onChangeWorkingDirectory={onChangeWorkingDirectory}
        workingDirectoryAccess={workingDirectoryAccess}
      />,
    );

    await userEvent.click(screen.getByTestId('working-dir-trigger'));
    await userEvent.click(screen.getByTestId('working-dir-pick'));
    await waitFor(() => expect(onChangeWorkingDirectory).toHaveBeenCalledWith('/Users/test/selected'));
    expect(screen.getByTestId('working-dir-trigger')).toHaveTextContent('selected');

    await userEvent.click(screen.getByTestId('working-dir-trigger'));
    await waitFor(() => expect(workingDirectoryAccess.recentDirectories).toHaveBeenCalled());
    await userEvent.hover(screen.getByTestId('working-dir-recent'));
    await userEvent.click(screen.getByTitle('/Users/test/previous'));
    await waitFor(() => expect(onChangeWorkingDirectory).toHaveBeenCalledWith('/Users/test/previous'));
    expect(workingDirectoryAccess.directoryExists).toHaveBeenCalledWith('/Users/test/previous');
  });

  it('renders package-owned attachment and working-directory capability errors', async () => {
    const transport = createFakeChatTransport();
    renderWithChatSurfaces(
      <ChatPane
        transport={transport}
        agents={agents}
        uploadAttachments={async () => {
          throw new Error('attachment upload unavailable');
        }}
        initialWorkingDirectory="/Users/test/current"
        workingDirectoryAccess={{
          pickWorkingDirectory: async () => null,
          recentDirectories: async () => {
            throw new Error('recent folders unavailable');
          },
          directoryExists: async () => true,
        }}
      />,
    );

    await userEvent.upload(
      screen.getByLabelText('Attach files', { selector: 'input' }),
      new File(['content'], 'notes.txt', { type: 'text/plain' }),
    );
    expect(await screen.findByText('Attachment upload failed. The file was not attached. Choose it again to retry.')).toBeInTheDocument();
    expect(screen.getByText(/attachment upload unavailable/)).toBeInTheDocument();

    await userEvent.click(screen.getByTestId('working-dir-trigger'));
    expect(await screen.findByText('recent folders unavailable')).toBeInTheDocument();
  });

  it('renders pending, invalid, and runtime inventory failure states', async () => {
    let resolveExists!: (exists: boolean) => void;
    const exists = new Promise<boolean>((resolve) => {
      resolveExists = resolve;
    });
    const transport = createFakeChatTransport();
    renderWithChatSurfaces(
      <ChatPane
        transport={transport}
        runtimeAccess={{
          listAgents: async () => {
            throw new Error('inventory unavailable');
          },
          rescanAgents: async () => [],
          daemonOnline: async () => false,
        }}
        initialWorkingDirectory="/work/pending"
        workingDirectoryAccess={{
          pickWorkingDirectory: async () => null,
          recentDirectories: async () => [],
          directoryExists: async () => exists,
        }}
      />,
    );

    // Two independent `status` banners are up at once here on purpose: CLI detection is
    // in flight (no `runtimeAccess` call has settled yet) at the same time the working
    // directory check is pending — each is its own source of truth, not a shared one.
    const statusTexts = screen.getAllByRole('status').map((el) => el.textContent);
    expect(statusTexts).toContain('Checking working directory…');
    expect(statusTexts).toContain('Loading available CLIs');
    await act(async () => resolveExists(false));
    expect(await screen.findByText('Working directory is unavailable.')).toBeInTheDocument();
    // `listAgents` REJECTED above: that is no answer yet (a daemon mid-restart), not a finished
    // detection that found nothing — so a plain "connecting" status while the pane retries, never
    // the red "No usable CLI" alert or the raw transport error (2026-09-28).
    expect(await screen.findByText('Connecting to the assistant…')).toBeInTheDocument();
    expect(screen.getByText('Connecting to the assistant…')).toHaveAttribute('role', 'status');
    expect(screen.queryByText('No usable CLI is selected.')).not.toBeInTheDocument();
    expect(screen.queryByText('inventory unavailable')).not.toBeInTheDocument();
    expect(screen.queryByText('Loading available CLIs')).not.toBeInTheDocument();
  });

  it('recovers from a failed CLI inventory without a reload once the daemon comes back', async () => {
    let online = false;
    const listAgents = vi
      .fn<() => Promise<ChatPaneAgent[]>>()
      .mockRejectedValueOnce(new Error('GET /api/agents answered 500'))
      .mockResolvedValue(agents);
    const transport = createFakeChatTransport();
    renderWithChatSurfaces(
      <ChatPane
        transport={transport}
        initialSelection={{ agentId: 'codex' }}
        runtimeStatusPollMs={20}
        runtimeAccess={{
          listAgents,
          rescanAgents: async () => [],
          daemonOnline: async () => online,
        }}
      />,
    );

    expect(await screen.findByText('Connecting to the assistant…')).toBeInTheDocument();
    expect(screen.queryByText('No usable CLI is selected.')).not.toBeInTheDocument();

    online = true;
    await waitFor(() => expect(screen.queryByText('Connecting to the assistant…')).not.toBeInTheDocument());
    expect(screen.queryByText('No usable CLI is selected.')).not.toBeInTheDocument();
    expect(listAgents).toHaveBeenCalledTimes(2);
  });

  it('shows a loading status while CLI detection is in flight, not the red unavailable banner', async () => {
    let resolveAgents!: (result: ChatPaneAgent[]) => void;
    const pending = new Promise<ChatPaneAgent[]>((resolve) => {
      resolveAgents = resolve;
    });
    const transport = createFakeChatTransport();
    renderWithChatSurfaces(
      <ChatPane
        transport={transport}
        runtimeAccess={{
          listAgents: () => pending,
          rescanAgents: async () => [],
          daemonOnline: async () => true,
        }}
      />,
    );

    // Detection has not resolved yet: a status, not an alert, and the composer must not have
    // flashed the red "no usable CLI" banner in the process.
    expect(screen.getByRole('status')).toHaveTextContent('Loading available CLIs');
    expect(screen.queryByText('No usable CLI is selected.')).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();

    await act(async () => resolveAgents([]));

    // Detection finished and genuinely found nothing usable: now, and only now, the red alert.
    expect(await screen.findByText('No usable CLI is selected.')).toBeInTheDocument();
    expect(screen.getByText('None of the listed coding CLIs is ready. Install one, sign in to it, then rescan in the agent picker.')).toBeInTheDocument();
    expect(screen.queryByText('Loading available CLIs')).not.toBeInTheDocument();
  });

  it('shows neither the loading status nor the unavailable alert once a usable agent resolves', async () => {
    let resolveAgents!: (result: ChatPaneAgent[]) => void;
    const pending = new Promise<ChatPaneAgent[]>((resolve) => {
      resolveAgents = resolve;
    });
    const transport = createFakeChatTransport();
    renderWithChatSurfaces(
      <ChatPane
        transport={transport}
        initialSelection={{ agentId: 'codex' }}
        runtimeAccess={{
          listAgents: () => pending,
          rescanAgents: async () => [],
          daemonOnline: async () => true,
        }}
      />,
    );

    expect(screen.getByRole('status')).toHaveTextContent('Loading available CLIs');

    await act(async () => resolveAgents(agents));

    expect(screen.queryByText('Loading available CLIs')).not.toBeInTheDocument();
    expect(screen.queryByText('No usable CLI is selected.')).not.toBeInTheDocument();
  });

  it('subscribes the daemon-relayed bridge when agentControl is supplied enabled', () => {
    const transport = createFakeChatTransport();
    const subscribe = vi.fn(() => () => {});
    renderWithChatSurfaces(
      <ChatPane
        transport={transport}
        agents={agents}
        agentControl={{
          enabled: true,
          bridgeAccess: {
            subscribe,
            respondSuccess: vi.fn(async () => undefined),
            respondError: vi.fn(async () => undefined),
          },
        }}
      />,
    );
    expect(subscribe).toHaveBeenCalledTimes(1);
  });

  /**
   * Regression coverage for the gap `useChatPaneAgentControl.hooks.ts`'s own `webmcp` option
   * already documented but `ChatPane` never actually wired: `agentControl.webmcp` used to be
   * dropped on the floor here (only `enabled`/`bridgeAccess` were forwarded), so no host could ever
   * reach the hook's WebMCP branch through the public component, regardless of what it passed.
   */
  it('registers this pane\'s own tools with document.modelContext when agentControl.webmcp is true', () => {
    const registerTool = vi.fn();
    Object.defineProperty(globalThis.document, 'modelContext', {
      configurable: true,
      writable: true,
      value: { registerTool, unregisterTool: vi.fn() },
    });
    try {
      const transport = createFakeChatTransport();
      renderWithChatSurfaces(
        <ChatPane transport={transport} agents={agents} agentControl={{ enabled: true, webmcp: true }} />,
        // WebMCP detection is the host's page port; bind the detector a host binds.
        { surfaces: hostChatSurfaces() },
      );
      expect(registerTool).toHaveBeenCalled();
    } finally {
      Reflect.deleteProperty(globalThis.document as unknown as Record<string, unknown>, 'modelContext');
    }
  });

  it('shows a rescan failure as an alert while keeping the last good inventory on screen', async () => {
    const transport = createFakeChatTransport();
    renderWithChatSurfaces(
      <ChatPane
        transport={transport}
        runtimeAccess={{
          listAgents: async () => agents,
          rescanAgents: async () => {
            throw new Error('rescan answered 503');
          },
          daemonOnline: async () => true,
        }}
      />,
    );
    await userEvent.click(await screen.findByRole('button', { name: 'Choose agent' }));
    await userEvent.click(screen.getByRole('button', { name: 'Rescan PATH' }));
    expect(await screen.findByText('rescan answered 503')).toHaveAttribute('role', 'alert');
    expect(screen.queryByText('Connecting to the assistant…')).not.toBeInTheDocument();
  });

  it('offers Retry instead of waiting forever once the model catalog stalls, and Retry rescans', async () => {
    vi.useFakeTimers();
    try {
      const stuck = { ...agents[0]!, discoveryPending: true };
      const rescanAgents = vi.fn(async () => [agents[0]!]);
      renderWithChatSurfaces(
        <ChatPane transport={createFakeChatTransport()} agents={[]} initialMessages={[welcome]}
          runtimeAccess={{
            listAgents: async () => [stuck],
            getAgentsRefreshAt: () => Date.now() + 16 * 60_000,
            rescanAgents,
            daemonOnline: async () => true,
          }} />,
      );
      // A long host TTL still allows fresh reads, so wait for the actual sweep to end.
      await act(async () => {});
      expect(screen.queryByText("The model catalog didn't load.")).not.toBeInTheDocument();
      await act(async () => vi.advanceTimersByTimeAsync(15 * 60_000));
      const notice = screen.getByText("The model catalog didn't load.");
      expect(screen.queryByText('Waiting for the active model catalog.')).not.toBeInTheDocument();
      await act(async () => { fireEvent.click(within(notice.parentElement!).getByRole('button', { name: 'Retry' })); });
      expect(rescanAgents).toHaveBeenCalledTimes(1);
      expect(screen.queryByText("The model catalog didn't load.")).not.toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it('delegates an explicit rescan to runtimeAccess and reflects the refreshed inventory', async () => {
    const transport = createFakeChatTransport();
    const rescanAgents = vi.fn(async () => [
      { id: 'claude', name: 'Claude CLI', available: true },
    ]);
    renderWithChatSurfaces(
      <ChatPane
        transport={transport}
        runtimeAccess={{
          listAgents: async () => agents,
          rescanAgents,
          daemonOnline: async () => true,
        }}
      />,
    );
    await userEvent.click(await screen.findByRole('button', { name: 'Choose agent' }));
    await userEvent.click(screen.getByRole('button', { name: 'Rescan PATH' }));
    expect(rescanAgents).toHaveBeenCalledTimes(1);
    expect(await screen.findByRole('radio', { name: /Claude CLI/ })).toBeInTheDocument();
  });

  it('reports a read error banner when a dropped item cannot be read from disk', async () => {
    const transport = createFakeChatTransport();
    const uploadAttachments = vi.fn(async (files: File[]) => files.map((file) => ({
      path: `/tmp/${file.name}`,
      name: file.name,
      kind: 'file' as const,
    })));
    renderWithChatSurfaces(<ChatPane transport={transport} agents={agents} uploadAttachments={uploadAttachments} />);

    const target = screen.getByTestId('chat-pane-file-drop-target');
    const unreadableItem = {
      kind: 'file',
      webkitGetAsEntry: () => ({
        isFile: true,
        isDirectory: false,
        file: (_resolve: (file: File) => void, reject: (error: Error) => void) => {
          reject(new Error('permission denied'));
        },
      }),
    };
    fireEvent.drop(target, {
      dataTransfer: { types: ['Files'], items: [unreadableItem], files: [] },
    });

    expect(await screen.findByText(FILE_SYSTEM_READ_ERROR_MESSAGE)).toBeInTheDocument();
    expect(uploadAttachments).not.toHaveBeenCalled();
  });

  it('lets a host that owns execution-mode switching drive it from the runtime picker', async () => {
    const transport = createFakeChatTransport();
    const onExecutionModeChange = vi.fn();
    renderWithChatSurfaces(
      <ChatPane
        transport={transport}
        agents={agents}
        executionMode="local"
        apiModeAvailable
        onExecutionModeChange={onExecutionModeChange}
      />,
    );
    await userEvent.click(screen.getByRole('button', { name: 'Choose agent' }));
    await userEvent.click(screen.getByRole('button', { name: 'Use API · BYOK' }));
    expect(onExecutionModeChange).toHaveBeenCalledWith('api');
  });

  it('sends the next typed message from the composer after an agent is picked', async () => {
    const transport = createFakeChatTransport();
    const user = userEvent.setup();
    const alternate: ChatPaneAgent = {
      id: 'other', name: 'Alternate CLI', available: true, models: [{ id: 'model', label: 'Model' }],
    };
    renderWithChatSurfaces(<ChatPane transport={transport} agents={[...agents, alternate]} />);

    await user.click(screen.getByRole('button', { name: 'Choose agent' }));
    screen.getByRole('radio', { name: /Alternate CLI/ }).focus();
    await user.keyboard('{Enter}');
    expect(screen.queryByRole('dialog', { name: 'Choose agent' })).not.toBeInTheDocument();
    expect(screen.getByRole('textbox')).toHaveFocus();

    await user.keyboard('Hello from the composer{Enter}');
    await waitFor(() => expect(transport.calls).toHaveLength(1));
    expect(transport.calls[0]?.input.agentId).toBe('other');
    expect(transport.calls[0]?.input.history.at(-1)).toMatchObject({ role: 'user', content: 'Hello from the composer' });
    act(() => transport.finish([]));
  });

  it('lets a configured BYOK turn use the composer with zero agent CLIs available', async () => {
    // Reproduces the owner-reported bug: `unavailable` gated purely on CLI selection, so a
    // correctly-configured BYOK setup (which calls the provider directly over HTTP, no CLI
    // involved) could never be used on a host with zero agent CLIs on PATH, e.g. a Docker
    // container.
    const transport = createFakeChatTransport();
    renderWithChatSurfaces(
      <ChatPane
        transport={transport}
        agents={[]}
        executionMode="api"
        apiModeAvailable
        byokRuntime={{ providerLabel: 'Google Gemini', model: 'gemini-2.5-flash-lite' }}
      />,
    );

    expect(screen.queryByText('No usable CLI is selected.')).not.toBeInTheDocument();
    expect(screen.getByPlaceholderText('Send a message…')).not.toBeDisabled();

    await userEvent.type(screen.getByPlaceholderText('Send a message…'), 'Hello from BYOK');
    expect(screen.getByRole('button', { name: 'Send' })).not.toBeDisabled();

    await userEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(transport.calls).toHaveLength(1));
  });

  it('still fails closed in local-CLI mode with zero agents on PATH — no regression', () => {
    const transport = createFakeChatTransport();
    renderWithChatSurfaces(<ChatPane transport={transport} agents={[]} />);

    expect(screen.getByText('No usable CLI is selected.')).toBeInTheDocument();
    expect(screen.getByPlaceholderText('Send a message…')).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled();
  });

  it('turns the unavailable banner into a working BYOK switch when the host wired onExecutionModeChange', async () => {
    // Owner-reported bug: a host with zero agent CLIs (e.g. a hosted container image) showed the
    // same dead-end "No usable CLI is selected." with no way forward, even though BYOK was a real,
    // configured way out. The banner must both say so AND actually flip the mode when a host has
    // wired the callback that makes that true.
    const transport = createFakeChatTransport();
    const onExecutionModeChange = vi.fn();
    renderWithChatSurfaces(
      <ChatPane
        transport={transport}
        agents={[]}
        executionMode="local"
        apiModeAvailable
        onExecutionModeChange={onExecutionModeChange}
      />,
    );

    expect(screen.getByText('No usable CLI is selected.')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Switch to BYOK' }));
    expect(onExecutionModeChange).toHaveBeenCalledWith('api');
  });

  it('falls back to copy-only BYOK pointer when apiModeAvailable but no onExecutionModeChange is wired', () => {
    // A host may report `apiModeAvailable` without wiring the callback that would make a button
    // meaningful. The pane must still point at BYOK as prose, never inventing an affordance it
    // cannot actually perform.
    const transport = createFakeChatTransport();
    renderWithChatSurfaces(<ChatPane transport={transport} agents={[]} executionMode="local" apiModeAvailable />);

    expect(
      screen.getByText('No usable CLI is selected — switch to BYOK to use your own API key.'),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Switch to BYOK' })).not.toBeInTheDocument();
  });

  it('does not offer to switch to BYOK when it is not actually available — the honest case', () => {
    // `apiModeAvailable` false means BYOK genuinely is not a way forward here (e.g. no key saved
    // anywhere). Telling the operator to "try BYOK" would be a lie, so the original message stands
    // alone with no pointer and no button.
    const transport = createFakeChatTransport();
    renderWithChatSurfaces(<ChatPane transport={transport} agents={[]} executionMode="local" apiModeAvailable={false} />);

    expect(screen.getByText('No usable CLI is selected.')).toBeInTheDocument();
    expect(
      screen.queryByText('No usable CLI is selected — switch to BYOK to use your own API key.'),
    ).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Switch to BYOK' })).not.toBeInTheDocument();
  });

  it('offers to open the agent picker when BYOK is not a way forward', async () => {
    const transport = createFakeChatTransport();
    renderWithChatSurfaces(<ChatPane transport={transport} agents={[]} agentHandle="help" />);

    const button = screen.getByRole('button', { name: 'Select an agent' });
    expect(button).toHaveAttribute('data-agent-element', 'help-choose-agent');
    await userEvent.click(button);
    expect(screen.getByRole('dialog', { name: 'Choose agent' })).toBeInTheDocument();
  });

  describe('composerHandle', () => {
    it('stopRun() stops the running reply like the Stop button, and does nothing when idle', async () => {
      const transport = createFakeChatTransport();
      transport.stopRun = vi.fn(async () => {});
      const composerHandle = createRef<ChatPaneComposerHandle | null>();
      renderWithChatSurfaces(<ChatPane transport={transport} agents={agents} composerHandle={composerHandle} />);

      act(() => composerHandle.current?.stopRun());
      expect(transport.stopRun).not.toHaveBeenCalled();

      await userEvent.type(screen.getByRole('textbox'), 'go{Enter}');
      await waitFor(() => expect(transport.calls).toHaveLength(1));
      act(() => composerHandle.current?.stopRun());
      await waitFor(() => expect(transport.stopRun).toHaveBeenCalledTimes(1));
      act(() => composerHandle.current?.stopRun());
      expect(transport.stopRun).toHaveBeenCalledTimes(1);
    });

    it('publishes insertText once mounted, appends onto an existing draft, and clears on unmount', () => {
      const composerHandle = createRef<ChatPaneComposerHandle | null>();
      const { unmount } = renderWithChatSurfaces(
        <ChatPane transport={createFakeChatTransport()} agents={agents} composerHandle={composerHandle} />,
      );

      // Populated by ChatPane's own mount effect — a host has no other way to learn the pane exists.
      expect(composerHandle.current).not.toBeNull();

      act(() => {
        composerHandle.current?.insertText('/Users/op/dropped-folder');
      });
      expect(screen.getByRole('textbox')).toHaveValue('/Users/op/dropped-folder');

      // A second insertion APPENDS onto whatever the operator already typed in between — it must
      // never clobber their own words, which is the whole reason `insertText` exists (a host that
      // wanted to replace the draft outright already has that: `workingDirectory`-style controlled
      // props, or just `pane.composer.setDraft` if it were public).
      fireEvent.change(screen.getByRole('textbox'), { target: { value: 'look at' } });
      act(() => {
        composerHandle.current?.insertText('/Users/op/dropped-folder');
      });
      expect(screen.getByRole('textbox')).toHaveValue('look at /Users/op/dropped-folder');

      unmount();
      expect(composerHandle.current).toBeNull();
    });

    it('does nothing when composerHandle is omitted — no crash, no phantom ref writes', () => {
      // The prop is optional; every other test in this file renders ChatPane without it. This test
      // exists only to make that omission an asserted case rather than an accident of coverage.
      expect(() => renderWithChatSurfaces(<ChatPane transport={createFakeChatTransport()} agents={agents} />)).not.toThrow();
    });
  });

  // These assert what the pane actually PUTS ON SCREEN, which line coverage cannot speak to: every
  // element below already executed during the tests above (they render a pane for other reasons),
  // so v8 reported them covered while nothing checked their output. Verified by mutation — before
  // these existed, deleting the eyebrow outright and making `title` be ignored entirely both left
  // the whole file green.
  describe('default header and chrome', () => {
    it('renders the eyebrow and puts the supplied title in the heading', () => {
      renderWithChatSurfaces(<ChatPane title="Starter Site" transport={createFakeChatTransport()} agents={agents} />);

      expect(screen.getByText('Workspace chat')).toBeInTheDocument();
      const heading = screen.getByRole('heading', { name: 'Starter Site' });
      expect(heading).toBeInTheDocument();
      // Specifically the title, not a coincidental match elsewhere in the pane.
      expect(heading.tagName).toBe('H1');
    });

    it('falls back to "Chat" as the heading when no title is supplied', () => {
      renderWithChatSurfaces(<ChatPane transport={createFakeChatTransport()} agents={agents} />);

      expect(screen.getByRole('heading', { name: 'Chat' })).toBeInTheDocument();
      expect(screen.queryByRole('heading', { name: 'Starter Site' })).not.toBeInTheDocument();
    });

    it('replaces the whole default header when a custom one is supplied', () => {
      renderWithChatSurfaces(
        <ChatPane
          title="Ignored"
          transport={createFakeChatTransport()}
          agents={agents}
          header={<div>Custom header</div>}
        />,
      );

      expect(screen.getByText('Custom header')).toBeInTheDocument();
      // The default header is replaced, not rendered alongside.
      expect(screen.queryByText('Workspace chat')).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'New thread' })).not.toBeInTheDocument();
    });

    it('labels the suggestions row and renders one button per suggestion', () => {
      renderWithChatSurfaces(
        <ChatPane
          transport={createFakeChatTransport()}
          agents={agents}
          suggestions={['Inspect this project', 'Add a filter']}
        />,
      );

      const group = screen.getByLabelText('Example prompts');
      expect(group).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Inspect this project' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Add a filter' })).toBeInTheDocument();
    });

    it('omits the suggestions row entirely when there are none', () => {
      renderWithChatSurfaces(<ChatPane transport={createFakeChatTransport()} agents={agents} />);

      expect(screen.queryByLabelText('Example prompts')).not.toBeInTheDocument();
    });

    it('labels the working-directory trigger, and swaps to the basename once one is chosen', async () => {
      const access = {
        pickWorkingDirectory: vi.fn(async () => '/Users/test/selected'),
        recentDirectories: vi.fn(async () => []),
        directoryExists: vi.fn(async () => true),
      };
      const { rerender } = renderWithChatSurfaces(
        <ChatPane transport={createFakeChatTransport()} agents={agents} workingDirectoryAccess={access} />,
      );

      // With nothing chosen the trigger carries the pane-supplied prompt.
      expect(screen.getByTestId('working-dir-trigger')).toHaveTextContent('Select working directory');

      rerender(
        <ChatPane
          transport={createFakeChatTransport()}
          agents={agents}
          workingDirectory="/Users/test/current"
          workingDirectoryAccess={access}
        />,
      );
      await waitFor(() => {
        expect(screen.getByTestId('working-dir-trigger')).toHaveTextContent('current');
      });
      expect(screen.getByTestId('working-dir-trigger')).not.toHaveTextContent('Select working directory');
    });

    it('shows the composer\'s folder-icon working-directory trigger, not the native picker, when no access is supplied', () => {
      renderWithChatSurfaces(
        <ChatPane
          transport={createFakeChatTransport()}
          agents={agents}
          initialWorkingDirectory="/Users/test/current"
        />,
      );

      expect(screen.getByTestId('composer-workdir-trigger')).toHaveAccessibleName(
        'Working directory: /Users/test/current',
      );
      expect(screen.queryByTestId('working-dir-trigger')).not.toBeInTheDocument();
      expect(screen.queryByText('Working directory')).not.toBeInTheDocument();
    });

    it('changes the working directory through the composer\'s lightweight popover when no native access is supplied', async () => {
      renderWithChatSurfaces(
        <ChatPane
          transport={createFakeChatTransport()}
          agents={agents}
          initialWorkingDirectory="/Users/test/current"
        />,
      );

      await userEvent.click(screen.getByTestId('composer-workdir-trigger'));
      const input = screen.getByTestId('composer-workdir-input');
      await userEvent.clear(input);
      await userEvent.type(input, '/Users/test/new{Enter}');

      expect(screen.getByTestId('composer-workdir-trigger')).toHaveAccessibleName(
        'Working directory: /Users/test/new',
      );
    });

    // Regression: a host with a native `workingDirectoryAccess` that opts into
    // `workingDirectoryControlPlacement="composer"` must get the composer's folder-icon trigger
    // wired to the NATIVE dialog — not the below-composer `WorkingDirPicker` this used to render
    // unconditionally whenever `workingDirectoryAccess` was supplied (the regression the owner
    // reported: the control appeared below the composer instead of next to "+").
    it('places the trigger in the composer, not below it, when access is supplied with placement="composer"', () => {
      const access = {
        pickWorkingDirectory: vi.fn(async () => '/Users/test/selected'),
        recentDirectories: vi.fn(async () => []),
        directoryExists: vi.fn(async () => true),
      };
      renderWithChatSurfaces(
        <ChatPane
          transport={createFakeChatTransport()}
          agents={agents}
          initialWorkingDirectory="/Users/test/current"
          workingDirectoryAccess={access}
          workingDirectoryControlPlacement="composer"
          workingDirectoryIcon="folder-upload-line"
        />,
      );

      expect(screen.getByTestId('composer-workdir-trigger')).toHaveAccessibleName(
        'Working directory: /Users/test/current',
      );
      expect(screen.getByTestId('composer-workdir-trigger').querySelector('.ri-folder-upload-line')).not.toBeNull();
      expect(screen.queryByTestId('working-dir-trigger')).not.toBeInTheDocument();
      expect(screen.queryByText('Select working directory')).not.toBeInTheDocument();
    });

    it('clicking the composer trigger in placement="composer" calls the native picker directly, with no popover', async () => {
      const access = {
        pickWorkingDirectory: vi.fn(async () => '/Users/test/selected'),
        recentDirectories: vi.fn(async () => []),
        directoryExists: vi.fn(async () => true),
      };
      renderWithChatSurfaces(
        <ChatPane
          transport={createFakeChatTransport()}
          agents={agents}
          initialWorkingDirectory="/Users/test/current"
          workingDirectoryAccess={access}
          workingDirectoryControlPlacement="composer"
        />,
      );

      await userEvent.click(screen.getByTestId('composer-workdir-trigger'));

      expect(access.pickWorkingDirectory).toHaveBeenCalledTimes(1);
      expect(screen.queryByTestId('composer-workdir-panel')).not.toBeInTheDocument();
      await waitFor(() => {
        expect(screen.getByTestId('composer-workdir-trigger')).toHaveAccessibleName(
          'Working directory: /Users/test/selected',
        );
      });
    });

    // Regression: `workingDirectoryControlPlacement="none"` must suppress every
    // working-directory control, including the composer's own lightweight popover trigger that
    // `resolveComposerWorkingDirectory` otherwise supplies whenever `workingDirectoryAccess` is
    // absent, regardless of placement. A host with no real filesystem path to offer (e.g. a
    // browser context) needs a way to render nothing rather than a non-functional control.
    it('renders no composer folder-icon trigger when placement="none", even without native access', () => {
      renderWithChatSurfaces(
        <ChatPane
          transport={createFakeChatTransport()}
          agents={agents}
          initialWorkingDirectory="/Users/test/current"
          workingDirectoryControlPlacement="none"
        />,
      );

      expect(screen.queryByTestId('composer-workdir-trigger')).not.toBeInTheDocument();
      expect(screen.queryByTestId('working-dir-trigger')).not.toBeInTheDocument();
    });

    it('renders neither the composer trigger nor the below-composer picker when placement="none" with native access supplied', () => {
      const access = {
        pickWorkingDirectory: vi.fn(async () => '/Users/test/selected'),
        recentDirectories: vi.fn(async () => []),
        directoryExists: vi.fn(async () => true),
      };
      renderWithChatSurfaces(
        <ChatPane
          transport={createFakeChatTransport()}
          agents={agents}
          initialWorkingDirectory="/Users/test/current"
          workingDirectoryAccess={access}
          workingDirectoryControlPlacement="none"
        />,
      );

      expect(screen.queryByTestId('composer-workdir-trigger')).not.toBeInTheDocument();
      expect(screen.queryByTestId('working-dir-trigger')).not.toBeInTheDocument();
    });
  });

  describe('injected default styles', () => {
    // Regression test: the queued-prompt strip's rules used to live ONLY in reference.css, an
    // opt-in stylesheet no host actually imports (the published 0.3.2 tarball does not even ship
    // the file) — CHAT_PANE_STYLES, injected automatically into every host by ChatPane.tsx, had
    // zero queue rules. Every host rendered the strip unstyled, which in one
    // host meant `<button>` fell through to that host's own global button styling and painted as
    // a large primary-colored pill overlapping the transcript. Asserts the rules now live in the
    // sheet every host actually gets, not just the opt-in one most hosts never import.
    // Q2 uses the common user bubble, with the delivery tag inside that bubble.
    it('uses the shared user bubble geometry and styles the internal Queued tag', () => {
      const bubbleRule = CHAT_PANE_STYLES.match(/\.jini-message-user \.jini-message-content \{([^}]*)\}/)?.[1] ?? '';
      expect(bubbleRule).toMatch(/margin-left:\s*auto/);
      expect(bubbleRule).toMatch(/background:\s*var\(--jini-chat-user-bubble,/);
      expect(bubbleRule).toMatch(/max-width:\s*88%/);
      const tagRule = CHAT_PANE_STYLES.match(/\.jini-message-queue-tag \{([^}]*)\}/)?.[1] ?? '';
      expect(tagRule).toMatch(/display:\s*block/);
      expect(tagRule).toMatch(/border:\s*1px solid currentColor/);
      expect(tagRule).toMatch(/font-size:\s*11px/);
    });

    // The specific failure an operator hit live: without an explicit reset, a host's own global
    // `button` styling (background/border/padding/border-radius/bold text) turns an icon
    // action into a full pill-shaped button. Asserting the reset directly (not just
    // that some rule exists) is what stops that exact regression from recurring silently.
    it('resets queue action buttons so a host global `button` style cannot repaint them as pills', () => {
      const cancelRule = CHAT_PANE_STYLES.match(/\.jini-message-queue-action \{([^}]*)\}/)?.[1] ?? '';
      expect(cancelRule).toMatch(/background:\s*none/);
      expect(cancelRule).toMatch(/border:\s*0/);
      expect(cancelRule).toMatch(/padding:\s*\S+/);
      expect(cancelRule).toMatch(/border-radius:\s*\S+/);
      expect(cancelRule).toMatch(/font-size:\s*\S+/);
      expect(cancelRule).toMatch(/font-weight:\s*\S+/);
    });

    it('queue actions retain keyboard focus and 32px targets, enlarged to 44px on touch screens', () => {
      const actionRule = CHAT_PANE_STYLES.match(/\.jini-message-queue-action \{([^}]*)\}/)?.[1];
      expect(actionRule).toMatch(/min-height:\s*32px/);
      expect(actionRule).toMatch(/min-width:\s*32px/);
      expect(CHAT_PANE_STYLES).toMatch(/@media \(pointer: coarse\) \{\s*\.jini-chat-pane \.jini-message-queue-action \{[^}]*min-height:\s*44px;\s*min-width:\s*44px/);
      expect(CHAT_PANE_STYLES.match(/\.jini-message-queue-action:focus-visible \{([^}]*)\}/)?.[1]).toMatch(/outline:\s*2px solid/);
    });
  });

  it('explains a failed typed-answer delivery without offering to send it as a new message', async () => {
    const transport = createFakeChatTransport();
    renderWithChatSurfaces(
      <ChatPane
        transport={transport}
        agents={agents}
        initialDraft="ship the post"
        deliverTypedAnswer={Object.assign(async () => 'failed' as const, { toolName: 'assistant_ask_choice' })}
      />,
    );
    fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Enter' });
    await waitFor(() => expect(transport.calls).toHaveLength(1));
    act(() => {
      transport.emit({ kind: 'tool_use', id: 'ask-1', name: 'assistant_ask_choice', input: {} });
      transport.emit({ kind: 'ext', name: 'unregistered-question', data: {} });
    });
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'publish it' } });
    fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Enter' });
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toBe('Your answer could not be delivered. Try sending it again.');
    expect(screen.queryByRole('button', { name: 'Send as a new message' })).toBeNull();
  });

  it('automatically sends a stale question answer as a normal message once, without an error notice', async () => {
    const transport = createFakeChatTransport();
    const post = vi.fn(async () => new Response(null, { status: 409 }));
    renderWithChatSurfaces(
      <ChatPane
        transport={transport}
        agents={agents}
        initialDraft="ship the post"
        deliverTypedAnswer={createTypedAnswerPoster({ baseUrl: '', fetch: post, toolName: 'assistant_ask_choice' })}
      />,
    );

    fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Enter' });
    await waitFor(() => expect(transport.calls).toHaveLength(1));
    act(() => {
      transport.emit({ kind: 'tool_use', id: 'ask-1', name: 'assistant_ask_choice', input: {} });
      transport.emit({ kind: 'ext', name: 'unregistered-question', data: {} });
    });

    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'publish it' } });
    fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Enter' });

    await waitFor(() => expect(screen.getByRole('textbox')).toHaveValue(''));
    expect(post).toHaveBeenCalledTimes(1);
    expect(post).toHaveBeenCalledWith('/api/mcp-ui/tool-calls', expect.objectContaining({
      body: JSON.stringify({ toolName: 'assistant_ask_choice', params: { __typedAnswer: 'publish it' } }),
    }));
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Send as a new message' })).toBeNull();
    expect(transport.calls).toHaveLength(1);
    expect(screen.getAllByText('publish it')).toHaveLength(1);
    act(() => transport.finish());
    await waitFor(() => expect(transport.calls).toHaveLength(2));
    expect(transport.calls[1]?.input.history.at(-1)?.content).toBe('publish it');
    expect(screen.getAllByText('publish it')).toHaveLength(1);
    fireEvent.keyDown(screen.getByRole('textbox'), { key: 'ArrowUp', selectionStart: 0, selectionEnd: 0 });
    expect(screen.getByRole('textbox')).toHaveValue('publish it');
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

it('hides prior automatic plugin usage immediately when the host chooses Off', () => {
  const initialMessages: ChatMessage[] = [{ id: 'plugin-turn', role: 'assistant', content: '', createdAt: 1,
    events: [{ kind: 'ext', name: 'agent_plugins', data: { conversationId: 'plugins-off-chat', plugins: [{ id: 'fixture', name: 'Fixture plugin' }] } }] }];
  const transport = createFakeChatTransport();
  const { rerender } = renderWithChatSurfaces(<ChatPane transport={transport} agents={agents} conversationId="plugins-off-chat" initialMessages={initialMessages} agentPluginsMode="auto" />);
  expect(screen.getByText('Using:')).toBeInTheDocument();
  rerender(<ChatPane transport={transport} agents={agents} conversationId="plugins-off-chat" initialMessages={initialMessages} agentPluginsMode="off" />);
  expect(screen.queryByText('Using:')).not.toBeInTheDocument();
});


describe('ChatPane accepted input recording', () => {
  it.each(['normal', 'answer', 'steer', 'queue', 'interrupt'] as const)(
    'shows and recalls an accepted %s once, including storage remount', async (path) => {
      let saved: readonly string[] = [];
      let transcript: ChatMessage[] = [];
      const storage = { read: async () => saved, write: async ({ entries }: { entries: readonly string[] }) => { saved = [...entries]; } };
      const transport = createFakeChatTransport();
      const answer: DeliverTypedAnswer = Object.assign(vi.fn(async () => 'delivered' as const), { toolName: 'assistant_ask_choice' });
      const steer = vi.fn(async () => 'delivered' as const);
      const view = renderWithChatSurfaces(<ChatPane transport={transport} agents={agents} initialDraft="first"
        composerHistoryScope={`accepted-${path}`} composerHistoryStorage={storage}
        onMessagesChange={messages => { transcript = messages; }}
        {...(path === 'answer' ? { deliverTypedAnswer: answer } : {})}
        {...(path === 'steer' ? { deliverMidRunMessage: steer } : {})} />);
      await act(async () => { fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Enter' }); });
      await waitFor(() => expect(saved).toEqual(['first']));
      if (path === 'normal') act(() => transport.finish());
      if (path === 'answer') act(() => {
        transport.emit({ kind: 'tool_use', id: 'ask', name: answer.toolName, input: {} });
        transport.emit({ kind: 'ext', name: 'mcp-ui', data: { uri: 'ui://ask' } });
      });
      fireEvent.change(screen.getByRole('textbox'), { target: { value: 'accepted text' } });
      await act(async () => {
        const event = { key: 'Enter', ...(path === 'interrupt' ? { ctrlKey: true } : {}) };
        fireEvent.keyDown(screen.getByRole('textbox'), event);
        fireEvent.keyDown(screen.getByRole('textbox'), event);
      });
      await waitFor(() => expect(saved).toEqual(['first', 'accepted text']));
      expect(screen.getAllByText('accepted text')).toHaveLength(1);
      if (path === 'answer' || path === 'steer' || path === 'queue') expect(transport.calls).toHaveLength(1);
      if (path === 'answer') act(() => transport.emit({ kind: 'tool_result', toolUseId: 'ask', content: JSON.stringify({ submitted: true, freeText: 'accepted text' }), isError: false }));
      if (path === 'steer') act(() => transport.emit({ kind: 'ext', name: 'user_message', data: { id: 'persisted-steer', text: 'accepted text', deliveryState: 'consumed' } }));
      if (path === 'queue') act(() => transport.finish());
      await waitFor(() => expect(screen.getAllByText('accepted text')).toHaveLength(1));
      expect(saved).toEqual(['first', 'accepted text']);
      fireEvent.keyDown(screen.getByRole('textbox'), { key: 'ArrowUp', selectionStart: 0, selectionEnd: 0 });
      expect(screen.getByRole('textbox')).toHaveValue('accepted text');
      act(() => transport.finish());
      const reloaded = JSON.parse(JSON.stringify(transcript)) as ChatMessage[];
      view.unmount();
      const recovered = renderWithChatSurfaces(<ChatPane transport={createFakeChatTransport()} agents={agents}
        composerHistoryScope={`accepted-${path}`} composerHistoryStorage={storage} initialMessages={reloaded} />);
      await waitFor(() => expect(screen.getAllByText('accepted text')).toHaveLength(1));
      fireEvent.keyDown(screen.getByRole('textbox'), { key: 'ArrowUp', selectionStart: 0, selectionEnd: 0 });
      expect(screen.getByRole('textbox')).toHaveValue('accepted text');
      expect(saved).toEqual(['first', 'accepted text']);
      recovered.unmount();
    },
  );

  it('reconstructs typed answer bubbles and recall from saved tool results alone', () => {
    renderWithChatSurfaces(<ChatPane transport={createFakeChatTransport()} agents={agents} initialMessages={[{
      id: 'saved-answer', role: 'assistant', content: '', runStatus: 'succeeded', events: [
        { kind: 'tool_use', id: 'ask-saved', name: 'assistant_ask_choice', input: {} },
        { kind: 'tool_result', toolUseId: 'ask-saved', content: JSON.stringify({ submitted: true, freeText: 'saved answer' }), isError: false },
      ],
    }]} />);
    expect(screen.getAllByText('saved answer')).toHaveLength(1);
    fireEvent.keyDown(screen.getByRole('textbox'), { key: 'ArrowUp', selectionStart: 0, selectionEnd: 0 });
    expect(screen.getByRole('textbox')).toHaveValue('saved answer');
  });

  it('keeps a rejected normal draft out of recall and preserves it for retry', async () => {
    const transport = createFakeChatTransport();
    transport.startRun = vi.fn(async () => { throw new Error('409 refused'); });
    let saved: readonly string[] = [];
    const storage = { read: async () => saved, write: async ({ entries }: { entries: readonly string[] }) => { saved = entries; } };
    renderWithChatSurfaces(<ChatPane transport={transport} agents={agents} composerHistoryStorage={storage} initialDraft="keep this draft" />);
    await act(async () => { fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Enter' }); });
    expect(screen.getByRole('textbox')).toHaveValue('keep this draft');
    expect(saved).toEqual([]);
    expect(document.querySelectorAll('.jini-message-user')).toHaveLength(0);
  });

  // Owner regression, 2026-10-27: a send made while the API restarted vanished with no word of why.
  it('says a send the server never accepted was not sent, and Retry sends the kept draft', async () => {
    const transport = createFakeChatTransport();
    const accept = transport.startRun.bind(transport);
    transport.startRun = vi.fn()
      .mockRejectedValueOnce(new Error('agent run failed to start (503): The Tovu server is restarting.'))
      .mockImplementation(accept);
    renderWithChatSurfaces(<ChatPane transport={transport} agents={agents} initialDraft="can you read the folder" />);
    await act(async () => { fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Enter' }); });
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('Not sent: agent run failed to start (503): The Tovu server is restarting.');
    expect(screen.queryByText(/Thinking/)).toBeNull();
    expect(screen.getByRole('textbox')).toHaveValue('can you read the folder');
    await act(async () => { fireEvent.click(within(alert).getByRole('button', { name: 'Retry' })); });
    expect(transport.startRun).toHaveBeenCalledTimes(2);
    expect(transport.calls.at(-1)?.input.history.at(-1)).toMatchObject({ role: 'user', content: 'can you read the folder' });
    expect(screen.queryByText(/Not sent/)).toBeNull();
    // The retried run was accepted: its own later failure belongs on its message, not here.
    act(() => transport.fail(new Error('runtime failed')));
    expect(screen.queryByText(/Not sent/)).toBeNull();
  });

  // Owner regression, 2026-10-27: the sent text sat in the composer for seconds under "Thinking…"
  // until the server accepted the run.
  function deferStart(transport: ReturnType<typeof createFakeChatTransport>) {
    const original = transport.startRun.bind(transport);
    let settle!: (failure: Error | null) => void;
    const gate = new Promise<Error | null>(resolve => { settle = resolve; });
    transport.startRun = vi.fn(async (input, handlers) => {
      const failure = await gate;
      if (failure) throw failure;
      return original(input, handlers);
    });
    return {
      original,
      accept: () => act(async () => { settle(null); }),
      refuse: (error: Error) => act(async () => { settle(error); }),
    };
  }

  it('empties the composer on send and says "Sending…" until the run is accepted, then "Thinking…"', async () => {
    const transport = createFakeChatTransport();
    const start = deferStart(transport);
    renderWithChatSurfaces(<ChatPane transport={transport} agents={agents} initialDraft="hello there" />);
    await act(async () => { fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Enter' }); });
    expect(screen.getByRole('textbox')).toHaveValue('');
    expect(screen.getByText('Sending…')).toBeInTheDocument();
    expect(screen.queryByText(/Thinking/)).toBeNull();
    await start.accept();
    expect(screen.queryByText('Sending…')).toBeNull();
    expect(screen.getByText('Thinking… 0 s')).toBeInTheDocument();
    expect(screen.getByRole('textbox')).toHaveValue('');
  });

  it('puts a refused send back into the empty composer', async () => {
    const transport = createFakeChatTransport();
    const start = deferStart(transport);
    renderWithChatSurfaces(<ChatPane transport={transport} agents={agents} initialDraft="hello there" />);
    await act(async () => { fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Enter' }); });
    expect(screen.getByRole('textbox')).toHaveValue('');
    await start.refuse(new Error('The Tovu server is restarting.'));
    expect(screen.getByRole('alert')).toHaveTextContent('Not sent: The Tovu server is restarting.');
    expect(screen.getByRole('textbox')).toHaveValue('hello there');
  });

  it('puts back a send refused before the composer even re-rendered', async () => {
    const transport = createFakeChatTransport();
    transport.startRun = vi.fn(async () => { throw new Error('connect ECONNREFUSED'); });
    renderWithChatSurfaces(<ChatPane transport={transport} agents={agents} initialDraft="hello there" />);
    await act(async () => { fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Enter' }); });
    expect(screen.getByRole('alert')).toHaveTextContent('Not sent: connect ECONNREFUSED');
    expect(screen.getByRole('textbox')).toHaveValue('hello there');
  });

  it('hands the text back when a host run-context hook throws during the send', async () => {
    const transport = createFakeChatTransport();
    const failure = new Error('context unavailable');
    const rejections: unknown[] = [];
    const onRejection = (reason: unknown) => { rejections.push(reason); };
    process.on('unhandledRejection', onRejection);
    try {
      renderWithChatSurfaces(<ChatPane transport={transport} agents={agents} initialDraft="hello there" runContext={() => { throw failure; }} />);
      await act(async () => { fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Enter' }); });
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
      expect(screen.getByRole('textbox')).toHaveValue('hello there');
      expect(transport.calls).toHaveLength(0);
      expect(rejections).toEqual([failure]);
    } finally { process.off('unhandledRejection', onRejection); }
  });

  it('never writes a refused send over new typing, and Retry still resends the refused text', async () => {
    const transport = createFakeChatTransport();
    const start = deferStart(transport);
    renderWithChatSurfaces(<ChatPane transport={transport} agents={agents} initialDraft="hello there" />);
    await act(async () => { fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Enter' }); });
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'next thought' } });
    await start.refuse(new Error('The Tovu server is restarting.'));
    expect(screen.getByRole('textbox')).toHaveValue('next thought');
    transport.startRun = vi.fn(start.original);
    await act(async () => { fireEvent.click(within(screen.getByRole('alert')).getByRole('button', { name: 'Retry' })); });
    expect(transport.calls.at(-1)?.input.history.at(-1)).toMatchObject({ role: 'user', content: 'hello there' });
    expect(screen.getByRole('textbox')).toHaveValue('next thought');
  });

  it('takes staged files out of the composer on send, hands them back on refusal, and Retry sends them', async () => {
    const transport = createFakeChatTransport();
    const start = deferStart(transport);
    const uploaded = { path: '/tmp/reference.png', name: 'reference.png', kind: 'image' as const };
    renderWithChatSurfaces(<ChatPane transport={transport} agents={agents} uploadAttachments={vi.fn(async () => [uploaded])} attachmentAccept="image/*" />);
    await userEvent.upload(screen.getByLabelText('Attach files', { selector: 'input' }), new File(['image bytes'], 'reference.png', { type: 'image/png' }));
    const staged = () => screen.queryByRole('button', { name: 'Remove reference.png' });
    await waitFor(() => expect(staged()).not.toBeNull());
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Use this reference' } });
    await act(async () => { fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Enter' }); });
    expect(screen.getByRole('textbox')).toHaveValue('');
    expect(staged()).toBeNull();
    await start.refuse(new Error('The Tovu server is restarting.'));
    expect(screen.getByRole('textbox')).toHaveValue('Use this reference');
    expect(staged()).not.toBeNull();
    transport.startRun = vi.fn(start.original);
    await act(async () => { fireEvent.click(within(screen.getByRole('alert')).getByRole('button', { name: 'Retry' })); });
    expect(transport.calls.at(-1)?.input.attachments).toEqual([uploaded]);
    expect(screen.getByRole('textbox')).toHaveValue('');
    expect(staged()).toBeNull();
  });

  it('keeps an accepted run that later fails on its own message, not as "Not sent"', async () => {
    const transport = createFakeChatTransport();
    renderWithChatSurfaces(<ChatPane transport={transport} agents={agents} initialDraft="hello" />);
    await act(async () => { fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Enter' }); });
    act(() => transport.fail(new Error('runtime failed')));
    expect(document.querySelectorAll('.jini-message-user')).toHaveLength(1);
    expect(screen.queryByText(/Not sent/)).toBeNull();
  });
});

// MOVE: Owner regression, 2026-10-20: preserve each submitted message and the screenshot's owner,
// while delivery remains one paid run. Inspect rendered bubbles as well as the transport payload.
describe('ChatPane queue behind a host Stop', () => {
  async function stopWithHeldReply(_required: {}, { queuedBefore }: { queuedBefore?: string } = {}) {
    const transport = createFakeChatTransport();
    let confirm!: () => void;
    const confirmed = new Promise<void>(resolve => { confirm = resolve; });
    transport.stopRun = () => confirmed;
    let pane!: UseChatPaneResult;
    renderWithChatSurfaces(<ChatPane transport={transport} agents={agents} initialDraft="first turn"
      useChatPaneHook={options => (pane = useChatPane(options))} />);
    await userEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(transport.calls).toHaveLength(1));
    const submit = (value: string) => {
      fireEvent.change(screen.getByRole('textbox'), { target: { value } });
      fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Enter' });
    };
    if (queuedBefore !== undefined) submit(queuedBefore);
    let stopping!: Promise<void>;
    act(() => { stopping = pane.conversation.cancelAndWait(); });
    submit('after the stop');
    await waitFor(() => expect(screen.getByRole('textbox')).toHaveValue(''));
    expect(transport.calls).toHaveLength(1);
    await act(async () => { confirm(); await stopping; });
    return { transport };
  }

  it('sends a message submitted after the stop request once the reply stops', async () => {
    const { transport } = await stopWithHeldReply({});
    await waitFor(() => expect(transport.calls).toHaveLength(2));
    expect(transport.calls[1]!.input.history.at(-1)?.content).toBe('after the stop');
    expect(screen.queryByTestId('chat-pane-queued')).toBeNull();
  });

  it('holds the whole queue, in order, behind a message queued before the stop', async () => {
    const { transport } = await stopWithHeldReply({}, { queuedBefore: 'before the stop' });
    expect(screen.getAllByTestId('chat-pane-queued')).toHaveLength(2);
    expect(transport.calls).toHaveLength(1);
    await userEvent.click(screen.getByRole('button', { name: 'Continue queue' }));
    expect(transport.calls[1]!.input.history.at(-1)?.content).toBe('before the stop\n\nafter the stop');
  });
});

describe('ChatPane per-message queue', () => {
  async function queueOwnerMessages(_required: {}, { reporter, runContext }: { reporter?: Pick<ErrorReporter, 'record'>; runContext?: (input: ChatPaneRunContextInput) => Record<string, never> } = {}) {
    const transport = createFakeChatTransport();
    const image = { path: 'attachment:footer', name: 'footer.png', kind: 'image' as const };
    let transcript: ChatMessage[] = [];
    const view = renderWithChatSurfaces(<ChatPane transport={transport} agents={agents} initialDraft="first turn"
      uploadAttachments={async () => [image]} onMessagesChange={messages => { transcript = messages; }} reporter={reporter} {...(runContext ? { runContext } : {})} />);
    await userEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(transport.calls).toHaveLength(1));
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'were you stuck?' } });
    fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Enter' });
    await userEvent.upload(screen.getByTestId('composer-attachment-input'), new File(['pixels'], 'footer.png', { type: 'image/png' }));
    await waitFor(() => expect(screen.getByTestId('composer-attachment-tray')).toBeInTheDocument());
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'add the footer icons' } });
    fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Enter' });
    await waitFor(() => expect(screen.getByRole('textbox')).toHaveValue(''));
    return { ...view, transport, image, transcript: () => transcript };
  }

  it('keeps a terminal error on its own reply and continues the entire queue once', async () => {
    const { transport, image } = await queueOwnerMessages({});
    act(() => transport.calls[0]!.handlers.onTerminal?.({ status: 'failed', events: [], error: new Error('Service unavailable') }));
    expect(screen.getByText('Service unavailable')).toBeInTheDocument();
    expect(screen.getAllByTestId('chat-pane-queued')).toHaveLength(2);
    expect(transport.calls).toHaveLength(1);
    const resume = screen.getByRole('button', { name: 'Continue queue' });
    await act(async () => { resume.click(); resume.click(); });
    expect(transport.calls).toHaveLength(2);
    expect(transport.calls[1]!.input.history.at(-1)?.content).toBe('were you stuck?\n\nadd the footer icons');
    expect(transport.calls[1]!.input.attachments).toEqual([image]);
    const interrupted = transport.calls[1]!.input.history.find(message => message.runStatus === 'failed');
    expect(interrupted).toBeDefined();
    expect(transport.calls[1]!.input.continueAfterAssistantId).toBe(interrupted!.id);
    expect(screen.getByText('Service unavailable')).toBeInTheDocument();
    expect(screen.queryByTestId('chat-pane-queued')).toBeNull();
  });

  it('keeps the reserved text and files after a host dispatch error without replacing new typing', async () => {
    let shouldThrow = true;
    const runContext = ({ prompt }: ChatPaneRunContextInput) => {
      if (prompt !== 'first turn' && shouldThrow) throw new Error('Context unavailable');
      return {};
    };
    const { transport, image } = await queueOwnerMessages({}, { runContext });
    act(() => transport.fail(new Error('Interrupted')));
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'new draft' } });
    await userEvent.click(screen.getByRole('button', { name: 'Continue queue' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not send the queued message');
    expect(transport.calls).toHaveLength(1);
    expect(screen.getAllByTestId('chat-pane-queued')).toHaveLength(2);
    expect(screen.getByRole('textbox')).toHaveValue('new draft');

    await userEvent.upload(screen.getByTestId('composer-attachment-input'), new File(['new pixels'], 'footer.png', { type: 'image/png' }));
    await waitFor(() => expect(screen.getByTestId('composer-attachment-tray')).toBeInTheDocument());
    shouldThrow = false;
    await userEvent.click(screen.getByRole('button', { name: 'Continue queue' }));
    expect(transport.calls).toHaveLength(2);
    expect(transport.calls[1]!.input.attachments).toEqual([image]);
    expect(screen.queryByTestId('chat-pane-queued')).toBeNull();
    expect(screen.getByRole('textbox')).toHaveValue('new draft');
    expect(screen.getByTestId('composer-attachment-tray')).toHaveTextContent('footer.png');
  });

  it('retries a refused queued batch from the error banner without sending the draft', async () => {
    const { transport } = await queueOwnerMessages({});
    const start = transport.startRun;
    transport.startRun = vi.fn<typeof start>().mockRejectedValueOnce(new Error('Batch refused')).mockImplementation(start);
    act(() => transport.fail(new Error('Interrupted')));
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'unfinished draft' } });
    await userEvent.click(screen.getByRole('button', { name: 'Continue queue' }));
    const banner = (await screen.findByText(/Batch refused/)).closest('[role="alert"]')!;
    await userEvent.click(within(banner as HTMLElement).getByRole('button', { name: 'Retry' }));
    expect(transport.calls.at(-1)?.input.history.at(-1)?.content).toBe('were you stuck?\n\nadd the footer icons');
    expect(screen.getByRole('textbox')).toHaveValue('unfinished draft');
  });

  it('restores the original partial reply and reports a refused retry separately', async () => {
    const transport = createFakeChatTransport();
    transport.startRun = vi.fn<typeof transport.startRun>().mockRejectedValue(new Error('Replacement unavailable'));
    const original: ChatMessage = {
      id: 'interrupted-reply', role: 'assistant', content: 'Original partial reply', runStatus: 'canceled',
      events: [{ kind: 'text', text: 'Original partial reply' }],
    };
    const messages: ChatMessage[] = [{ id: 'request', role: 'user', content: 'Original request' }, original];
    const onMessagesChange = vi.fn<(messages: ChatMessage[]) => void>();
    renderWithChatSurfaces(<ChatPane transport={transport} agents={agents}
      initialMessages={messages} onMessagesChange={onMessagesChange} />);
    expect(screen.getByRole('button', { name: 'Retry turn' })).toHaveClass('jini-chat-recovery-action');
    await userEvent.click(screen.getByRole('button', { name: 'Retry turn' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Replacement unavailable');
    expect(screen.getByText('Original partial reply')).toBeInTheDocument();
    expect(onMessagesChange).toHaveBeenLastCalledWith(messages);
    expect(screen.getByRole('button', { name: 'Retry turn' })).toBeEnabled();
    expect(transport.startRun).toHaveBeenCalledOnce();
  });

  it('hides queue recovery controls while disabled and never starts another turn', async () => {
    const transport = createFakeChatTransport();
    const initialMessages: ChatMessage[] = [
      { id: 'request', role: 'user', content: 'First request' },
      { id: 'reply', role: 'assistant', content: 'Partial reply', runStatus: 'canceled' },
    ];
    const view = renderWithChatSurfaces(<ChatPane transport={transport} agents={agents} initialMessages={initialMessages} disabled />);
    expect(screen.getByText('Partial reply')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Retry turn' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Continue queue' })).toBeNull();
    expect(transport.calls).toHaveLength(0);
    view.rerender(<ChatPane transport={transport} agents={agents} initialMessages={initialMessages} />);
    await userEvent.click(screen.getByRole('button', { name: 'Retry turn' }));
    expect(transport.calls).toHaveLength(1);
  });

  it('can retry the failed turn while a refused queue batch is held', async () => {
    const { transport } = await queueOwnerMessages({});
    const start = transport.startRun;
    transport.startRun = vi.fn<typeof start>().mockRejectedValueOnce(new Error('Batch refused')).mockImplementation(start);
    act(() => transport.fail(new Error('Interrupted')));
    await userEvent.click(screen.getByRole('button', { name: 'Continue queue' }));
    expect(await screen.findByText(/Batch refused/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Retry turn' }));
    expect(transport.calls.map(call => call.input.history.at(-1)?.content)).toEqual(['first turn', 'first turn']);
    expect(screen.getAllByTestId('chat-pane-queued')).toHaveLength(2);
  });

  it('retries only the interrupted turn and waits for success before draining', async () => {
    const { transport, transcript } = await queueOwnerMessages({});
    act(() => transport.fail(new Error('Connection lost')));
    expect(screen.getByText('Connection lost')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Retry turn' }));
    expect(transport.calls.map(call => call.input.history.at(-1)?.content)).toEqual(['first turn', 'first turn']);
    await waitFor(() => expect(transcript().at(-1)).toMatchObject({ runStatus: 'running', runId: 'run-2' }));
    expect(screen.getAllByTestId('chat-pane-queued')).toHaveLength(2);
    act(() => transport.calls[1]!.handlers.onTerminal?.({ status: 'canceled', events: [] }));
    expect(screen.getAllByTestId('chat-pane-queued')).toHaveLength(2);
    expect(transport.calls).toHaveLength(2);
    await userEvent.click(screen.getByRole('button', { name: 'Retry turn' }));
    await act(async () => transport.finish());
    expect(transport.calls).toHaveLength(4);
    expect(transport.calls[3]!.input.history.at(-1)?.content).toBe('were you stuck?\n\nadd the footer icons');
  });

  it('shows two queued bubbles with the screenshot only on message 2 and an empty composer', async () => {
    await queueOwnerMessages({});
    const bubbles = screen.getAllByTestId('chat-pane-queued');
    expect(bubbles).toHaveLength(2);
    expect(bubbles[0]).toHaveTextContent('were you stuck?');
    expect(bubbles[0]!.querySelector('.jini-message-attachment-chip')).toBeNull();
    expect(bubbles[1]).toHaveTextContent('add the footer icons');
    expect(bubbles[1]!.querySelector('[aria-label="Open footer.png"]')).toBeInTheDocument();
    expect(bubbles.map(bubble => within(bubble).getByRole('button', { name: 'Remove queued message' }).querySelector('svg') !== null)).toEqual([true, true]);
    expect(bubbles.map(bubble => within(bubble).getByRole('button', { name: 'Send now' }).querySelector('svg') !== null)).toEqual([true, true]);
    expect(screen.queryByTestId('composer-attachment-tray')).toBeNull();
  });

  it('flushes one combined turn with the screenshot and displays separate history bubbles, including reload', async () => {
    const fixture = await queueOwnerMessages({});
    act(() => fixture.transport.finish());
    await waitFor(() => expect(fixture.transport.calls).toHaveLength(2));
    expect(fixture.transport.calls[1]!.input.history.at(-1)?.content).toBe('were you stuck?\n\nadd the footer icons');
    expect(fixture.transport.calls[1]!.input.attachments).toEqual([fixture.image]);
    expect(screen.queryAllByTestId('chat-pane-queued')).toHaveLength(0);
    const first = screen.getByText('were you stuck?').closest('[data-message-id]');
    const second = screen.getByText('add the footer icons').closest('[data-message-id]');
    expect(first).not.toBe(second);
    expect(first!.querySelector('.jini-message-attachment-chip')).toBeNull();
    expect(second!.querySelector('[aria-label="Open footer.png"]')).toBeInTheDocument();
    act(() => fixture.transport.finish());
    const persisted = JSON.parse(JSON.stringify(fixture.transcript())) as ChatMessage[];
    fixture.unmount();
    renderWithChatSurfaces(<ChatPane transport={createFakeChatTransport()} agents={agents} initialMessages={persisted} />);
    expect(screen.getByText('were you stuck?').closest('[data-message-id]')).toHaveAttribute('data-message-id', first!.getAttribute('data-message-id'));
    expect(screen.getByText('add the footer icons').closest('[data-message-id]')).toHaveAttribute('data-message-id', second!.getAttribute('data-message-id'));
    expect(screen.getByRole('button', { name: 'Open footer.png' })).toBeInTheDocument();
  });

  it.each([0, 1])('cancels only queued message %s and delivers only the surviving message and its files', async index => {
    const { transport, image } = await queueOwnerMessages({});
    await userEvent.click(screen.getAllByRole('button', { name: 'Remove queued message' })[index]!);
    const remaining = screen.getAllByTestId('chat-pane-queued');
    expect(remaining).toHaveLength(1);
    expect(remaining[0]).toHaveTextContent(index === 0 ? 'add the footer icons' : 'were you stuck?');
    act(() => transport.finish());
    await waitFor(() => expect(transport.calls).toHaveLength(2));
    expect(transport.calls[1]!.input.history.at(-1)?.content).toBe(index === 0 ? 'add the footer icons' : 'were you stuck?');
    expect(transport.calls[1]!.input.attachments).toEqual(index === 0 ? [image] : undefined);
  });

  it('canceling the last bubble empties the queue and never sends either message', async () => {
    const { transport } = await queueOwnerMessages({});
    await userEvent.click(screen.getAllByRole('button', { name: 'Remove queued message' })[0]!);
    await userEvent.click(screen.getByRole('button', { name: 'Remove queued message' }));
    expect(screen.queryAllByTestId('chat-pane-queued')).toHaveLength(0);
    expect(screen.queryByTestId('composer-attachment-tray')).toBeNull();
    act(() => transport.finish());
    expect(transport.calls).toHaveLength(1);
  });

  it('sends only the clicked queued bubble after stopping, with its files and the composer draft intact', async () => {
    const { transport, image } = await queueOwnerMessages({});
    let finishStop!: () => void;
    transport.stopRun = vi.fn(() => new Promise<void>(resolve => { finishStop = resolve; }));
    transport.fetchRunStatus = vi.fn(async () => 'canceled' as const);
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'still composing' } });
    const queued = screen.getAllByTestId('chat-pane-queued');
    await userEvent.click(within(queued[1]!).getByRole('button', { name: 'Send now' }));
    await waitFor(() => expect(transport.stopRun).toHaveBeenCalledTimes(1));
    expect(transport.calls).toHaveLength(1);
    expect(queued[1]).toHaveAttribute('aria-busy', 'true');
    expect(queued[0]).toHaveAttribute('aria-busy', 'false');
    expect(screen.getAllByRole('button', { name: 'Send now' }).every(button => (button as HTMLButtonElement).disabled)).toBe(true);
    await act(async () => finishStop());
    await waitFor(() => expect(transport.calls).toHaveLength(2));
    expect(transport.calls[1]!.input.history.at(-1)?.content).toBe('add the footer icons');
    expect(transport.calls[1]!.input.attachments).toEqual([image]);
    expect(screen.getByTestId('chat-pane-queued')).toHaveTextContent('were you stuck?');
    expect(screen.getByRole('textbox')).toHaveValue('still composing');
  });

  it('shows a failed Send now and keeps the queued bubble available for retry', async () => {
    const { reporter, reports } = createRecordingReporter({ ids: ['ERR-1111-1111-1111-0001'], iso: '2026-01-01T00:00:00.000Z' });
    const { transport } = await queueOwnerMessages({}, { reporter });
    transport.stopRun = vi.fn(async () => { throw new Error('Could not stop the current reply'); });
    await userEvent.click(screen.getAllByRole('button', { name: 'Send now' })[1]!);
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(/^Queued message could not be sent\. Try Send now again\. Could not send the queued message\. Try sending it again\. \(error ERR-1111-1111-1111-0001\)$/);
    expect(reports).toHaveLength(1);
    expect(alert).not.toHaveTextContent('Could not stop the current reply');
    expect(screen.getAllByTestId('chat-pane-queued')).toHaveLength(2);
    expect(screen.getAllByRole('button', { name: 'Send now' })[1]).toBeEnabled();
    expect(transport.calls).toHaveLength(1);
    transport.stopRun = vi.fn(async () => {});
    transport.fetchRunStatus = vi.fn(async () => 'canceled' as const);
    await userEvent.click(screen.getAllByRole('button', { name: 'Send now' })[1]!);
    await waitFor(() => expect(transport.calls).toHaveLength(2));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});

it('describes a failed file upload without rendering an empty details section, then allows retry', async () => {
  const transport = createFakeChatTransport();
  const attachment = { path: 'attachment:retry-file', name: 'notes.txt', kind: 'file' as const };
  const uploadAttachments = vi.fn().mockRejectedValueOnce(new Error('  ')).mockResolvedValueOnce([attachment]);
  renderWithChatSurfaces(<ChatPane transport={transport} agents={agents} uploadAttachments={uploadAttachments} />);
  const user = userEvent.setup();
  const input = screen.getByLabelText('Attach files', { selector: 'input' });
  await user.upload(input, new File(['first'], 'notes.txt', { type: 'text/plain' }));
  const alert = await screen.findByRole('alert');
  expect(alert.textContent).toBe('Attachment upload failed. The file was not attached. Choose it again to retry.');
  expect(screen.queryByText('notes.txt')).toBeNull();
  await user.upload(input, new File(['retry'], 'notes.txt', { type: 'text/plain' }));
  expect(await screen.findByText('notes.txt')).toBeInTheDocument();
  expect(screen.queryByRole('alert')).toBeNull();
});

it('hides the manual working-directory control when the host requests no control and provides no native picker', async () => {
  const transport = createFakeChatTransport();
  renderWithChatSurfaces(<ChatPane transport={transport} agents={agents} workingDirectoryControlPlacement="none" />);
  expect(screen.queryByTestId('working-dir-trigger')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Select working directory' })).toBeNull();
  await userEvent.type(screen.getByRole('textbox'), 'Use the host default directory');
  await userEvent.click(screen.getByRole('button', { name: 'Send' }));
  await waitFor(() => expect(transport.calls).toHaveLength(1));
  expect(transport.calls[0]?.input.history).toMatchObject([{ content: 'Use the host default directory' }]);
  act(() => transport.finish([]));
});

it('forwards API reasoning to the workspace composer and keeps the embed composer clear', async () => {
  const onByokReasoningChange = vi.fn();
  const transport = createFakeChatTransport();
  const props = {
    transport, agents: [], executionMode: 'api' as const, apiModeAvailable: true,
    byokRuntime: { model: 'api-model', reasoning: { options: [{ id: 'high', label: 'High' }] } },
    onByokReasoningChange,
    composerSlots: { footerLeadingAccessory: <span>Host composer accessory</span> },
  };
  const { rerender } = renderWithChatSurfaces(<ChatPane {...props} />);
  expect(screen.getByText('Host composer accessory')).toBeInTheDocument();
  await userEvent.click(screen.getByRole('button', { name: 'Reasoning: Default' }));
  await userEvent.click(screen.getByRole('menuitemradio', { name: 'High' }));
  expect(onByokReasoningChange.mock.calls).toEqual([['high']]);
  rerender(<ChatPane {...props} variant="embed" />);
  expect(screen.queryByRole('button', { name: 'Reasoning: Default' })).toBeNull();
});
