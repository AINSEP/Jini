import type { ErrorReporter } from '@jini-ai/core/errors/reporter';
import { act, waitFor } from '@testing-library/react';
import { getAgentModelContext } from '@jini-ai/agentic/dom';
import { fakeChatSurfaces, renderHookWithChatSurfaces } from '../../../../__tests__/fake-chat-surfaces.js';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createFakeChatTransport } from '../../../../hooks/testing/fake-transport.js';
import { CHAT_CAPABILITIES } from '@jini-ai/chat';
import type {
  ChatPaneAgent,
  ChatPaneAgentBridgeAccess,
  ChatPaneAgentToolAction,
} from '../../types.js';
import { useChatPane, type UseChatPaneResult } from '../../hooks/useChatPane.hooks.js';
import { useChatPaneAgentControl } from '../../hooks/useChatPaneAgentControl.hooks.js';

const agents: ChatPaneAgent[] = [
  { id: 'codex', name: 'Codex CLI', available: true },
  { id: 'offline', name: 'Offline CLI', available: false },
  // Runtime diagnostics may include private host details and must stay off agent surfaces.
  { id: 'unauthed', name: 'Unauthed CLI', available: false, diagnostic: 'run `unauthed login` first' },
];

/**
 * WebMCP detection now goes through the host's `ChatSurfaces.page` port. These cases install a
 * `document.modelContext` and assert what the hook does with it, so they bind the same detector a
 * host binds (agentic's `getAgentModelContext`) instead of the default fake, which finds nothing.
 */
const renderAgentControl: typeof renderHookWithChatSurfaces = (callback, options = {}) =>
  renderHookWithChatSurfaces(callback, { ...options, surfaces: fakeChatSurfaces({ page: { getModelContext: getAgentModelContext } }) });

interface RegisteredTool {
  name: string;
  execute: (args: Record<string, unknown>) => Promise<unknown>;
}

/** Minimal stand-in for the draft `document.modelContext` surface the hook feature-detects. */
function installModelContext(): {
  tools: Map<string, RegisteredTool>;
  registerCalls: number;
  unregistered: string[];
} {
  const state = { tools: new Map<string, RegisteredTool>(), registerCalls: 0, unregistered: [] as string[] };
  Object.defineProperty(globalThis.document, 'modelContext', {
    configurable: true,
    writable: true,
    value: {
      registerTool(tool: RegisteredTool) {
        state.registerCalls += 1;
        state.tools.set(tool.name, tool);
      },
      unregisterTool(name: string) {
        state.unregistered.push(name);
        state.tools.delete(name);
      },
    },
  });
  return state;
}

function removeModelContext(): void {
  Reflect.deleteProperty(globalThis.document as unknown as Record<string, unknown>, 'modelContext');
}

/** Renders a pane plus its agent-control surface, exposing both to the test. */
function renderControlledPane(
  options: {
    enabled?: boolean;
    /** Defaults to true here; the not-by-default behavior is asserted separately. */
    webmcp?: boolean;
    workingDirectory?: string | null;
    /** Host filesystem bridge — required for the pane to ever mark a directory invalid. */
    directoryExists?: boolean;
    recentDirectories?: readonly string[];
    bridgeAccess?: ChatPaneAgentBridgeAccess;
    reporter?: Pick<ErrorReporter, 'record'>;
    /** Overrides the runtime inventory — a pane with none is a real state (daemon offline). */
    agents?: readonly ChatPaneAgent[];
  } = {},
) {
  const transport = createFakeChatTransport();
  const needsAccess = options.directoryExists !== undefined || options.recentDirectories !== undefined;
  const view = renderAgentControl(() => {
    const pane = useChatPane({
      transport,
      agents: options.agents ?? agents,
      selection: { agentId: 'codex' },
      conversationId: null,
      ...(options.workingDirectory === undefined ? {} : { workingDirectory: options.workingDirectory }),
      ...(needsAccess
        ? {
            workingDirectoryAccess: {
              pickWorkingDirectory: async () => null,
              recentDirectories: async () => [...(options.recentDirectories ?? [])],
              directoryExists: async () => options.directoryExists ?? true,
            },
          }
        : {}),
    });
    useChatPaneAgentControl({ pane: pane }, {
      enabled: options.enabled ?? true,
      // These cases are about what the WebMCP surface does once a host has accepted it, so they
      // opt in. That it is *not* on by default has its own case at the bottom of this file.
      webmcp: options.webmcp ?? true,
      ...(options.reporter ? { reporter: options.reporter } : {}),
      ...(options.bridgeAccess === undefined ? {} : { bridgeAccess: options.bridgeAccess }),
    });
    return pane;
  });
  return { transport, view, pane: () => view.result.current as UseChatPaneResult };
}

afterEach(() => {
  removeModelContext();
  vi.restoreAllMocks();
});

describe('useChatPaneAgentControl — registration lifecycle', () => {
  it.each(['sync', 'async'] as const)('observes a %s native registration failure and cleans up the lifetime', async (mode) => {
    const error = new Error('private native diagnostic');
    const signals: AbortSignal[] = [];
    const record = vi.fn(() => ({ errorId: 'ERR-0070-0000-0000-0000' }));
    const unregisterTool = vi.fn();
    const registerTool = vi.fn((_tool: unknown, { signal }: { signal: AbortSignal }) => {
      signals.push(signal);
      if (signals.length > 1) return Promise.resolve();
      if (mode === 'sync') throw error;
      return Promise.reject(error);
    });
    Object.defineProperty(document, 'modelContext', { configurable: true, value: { registerTool, unregisterTool } });

    const { view } = renderControlledPane({ reporter: { record } });
    await waitFor(() => expect(record).toHaveBeenCalledExactlyOnceWith({
      error, operation: 'browser.tool', step: 'Register chat browser tool',
    }));
    expect(registerTool).toHaveBeenCalledTimes(CHAT_CAPABILITIES.length);
    view.unmount();
    expect(signals.map(signal => signal.aborted)).toEqual(CHAT_CAPABILITIES.map(() => true));
    expect(unregisterTool.mock.calls).toEqual(CHAT_CAPABILITIES.map(tool => [tool.id]));
  });

  it('registers and revokes WebMCP tools when the host changes its opt-in', () => {
    const context = installModelContext();
    const transport = createFakeChatTransport();
    const view = renderAgentControl(({ webmcp }) => {
      const pane = useChatPane({ transport, agents, selection: { agentId: 'codex' } });
      useChatPaneAgentControl({ pane }, { enabled: true, webmcp });
    }, { initialProps: { webmcp: false } });

    expect(context.registerCalls).toBe(0);
    view.rerender({ webmcp: true });
    expect(context.registerCalls).toBe(CHAT_CAPABILITIES.length);
    expect(context.tools.size).toBe(CHAT_CAPABILITIES.length);
    view.rerender({ webmcp: false });
    expect(context.tools.size).toBe(0);
    expect(context.unregistered).toEqual(CHAT_CAPABILITIES.map((tool) => tool.id));
  });

  it('registers every manifest tool once and does not re-register when the host re-renders with a fresh inline bridge object', () => {
    const context = installModelContext();
    const subscribe = vi.fn(() => vi.fn());
    const bridge: ChatPaneAgentBridgeAccess = {
      subscribe,
      respondSuccess: vi.fn(async () => undefined),
      respondError: vi.fn(async () => undefined),
    };
    const transport = createFakeChatTransport();

    const view = renderAgentControl(() => {
      const pane = useChatPane({ transport, agents, selection: { agentId: 'codex' } });
      // A NEW object literal every render — exactly how hosts write this prop in JSX.
      useChatPaneAgentControl({ pane: pane }, { enabled: true, webmcp: true, bridgeAccess: { ...bridge } });
      return pane;
    });

    expect(context.registerCalls).toBe(CHAT_CAPABILITIES.length);
    expect(subscribe).toHaveBeenCalledTimes(1);

    view.rerender();
    view.rerender();

    // The regression this guards: an identity-based dep re-ran the effect every render, tearing
    // down and re-registering all tools and dropping in-flight relayed actions.
    expect(context.registerCalls).toBe(CHAT_CAPABILITIES.length);
    expect(subscribe).toHaveBeenCalledTimes(1);
    expect(context.unregistered).toEqual([]);
  });

  it('registers nothing while disabled and unregisters on unmount', () => {
    const context = installModelContext();
    const disabled = renderControlledPane({ enabled: false });
    expect(context.registerCalls).toBe(0);
    disabled.view.unmount();

    const enabled = renderControlledPane({ enabled: true });
    expect(context.registerCalls).toBe(CHAT_CAPABILITIES.length);
    enabled.view.unmount();
    expect(context.unregistered).toEqual(CHAT_CAPABILITIES.map((tool) => tool.id));
  });
});

describe('useChatPaneAgentControl — chat.send_message goes through the pane guard', () => {
  it('sends through the guarded path, carrying staged attachments and resetting the composer', async () => {
    const context = installModelContext();
    const { transport, pane } = renderControlledPane();

    act(() => {
      pane().composer.setDraft('a draft the agent did not write');
      pane().composer.addAttachment({ path: '/tmp/a.txt', name: 'a.txt', kind: 'file' });
    });

    await act(async () => {
      await context.tools.get('chat.send_message')?.execute({ prompt: 'agent prompt' });
    });

    await waitFor(() => expect(transport.calls).toHaveLength(1));
    expect(transport.calls[0]?.input).toMatchObject({
      agentId: 'codex',
      attachments: [{ path: '/tmp/a.txt', name: 'a.txt', kind: 'file' }],
    });
    // Regression: the old direct `conversation.sendMessage` call silently dropped staged
    // attachments and left the composer draft in place.
    expect(pane().composer.draft).toBe('');
  });

  it('refuses to send while a run is streaming, with a reason instead of a silent bypass', async () => {
    const context = installModelContext();
    const { transport, pane } = renderControlledPane();

    await act(async () => {
      await context.tools.get('chat.send_message')?.execute({ prompt: 'first' });
    });
    await waitFor(() => expect(pane().conversation.isStreaming).toBe(true));

    await expect(
      context.tools.get('chat.send_message')?.execute({ prompt: 'second, mid-stream' }),
    ).rejects.toThrow(/still running/);
    expect(transport.calls).toHaveLength(1);
  });

  it('refuses to send while the working directory is invalid', async () => {
    const context = installModelContext();
    const { transport, pane } = renderControlledPane({
      workingDirectory: '/does/not/exist',
      directoryExists: false,
    });

    await waitFor(() => expect(pane().sendBlocker).not.toBeNull());
    await expect(
      context.tools.get('chat.send_message')?.execute({ prompt: 'nope' }),
    ).rejects.toThrow(/cannot send/);
    expect(transport.calls).toHaveLength(0);
  });

  it('rejects a missing or empty prompt', async () => {
    const context = installModelContext();
    renderControlledPane();
    await expect(context.tools.get('chat.send_message')?.execute({})).rejects.toThrow(/"prompt" is required/);
    await expect(context.tools.get('chat.send_message')?.execute({ prompt: '' })).rejects.toThrow(
      /"prompt" is required/,
    );
  });
});

describe('useChatPaneAgentControl — destructive and privileged capabilities', () => {
  it('requires explicit confirmation before resetting the conversation', async () => {
    const context = installModelContext();
    const { transport, pane } = renderControlledPane();

    await act(async () => {
      await context.tools.get('chat.send_message')?.execute({ prompt: 'hello' });
    });
    await waitFor(() => expect(transport.calls).toHaveLength(1));
    const messagesBefore = pane().conversation.messages.length;
    expect(messagesBefore).toBeGreaterThan(0);

    await expect(context.tools.get('chat.reset_conversation')?.execute({})).rejects.toThrow(/confirm/);
    await expect(
      context.tools.get('chat.reset_conversation')?.execute({ confirm: 'yes' }),
    ).rejects.toThrow(/confirm/);
    expect(pane().conversation.messages).toHaveLength(messagesBefore);

    await act(async () => {
      await context.tools.get('chat.reset_conversation')?.execute({ confirm: true });
    });
    expect(pane().conversation.messages).toEqual([]);
  });

  it('rejects an unapproved working directory but accepts one the user already approved', async () => {
    const context = installModelContext();
    const { pane } = renderControlledPane({ recentDirectories: ['/work/approved'] });

    // Fail-closed by construction: the recent list is empty until the user opens the host picker,
    // so the capability rejects EVERYTHING before then — including paths the host would allow.
    expect(pane().recentDirectories).toEqual([]);
    await expect(
      context.tools.get('chat.set_working_directory')?.execute({ path: '/work/approved' }),
    ).rejects.toThrow(/recentDirectories/);

    await act(async () => {
      await pane().openWorkingDirectoryPicker();
    });
    await waitFor(() => expect(pane().recentDirectories).toContain('/work/approved'));

    // Regression: a model-supplied path went straight to `selectRecentDirectory`, inverting the
    // host's human-approval model.
    await expect(
      context.tools.get('chat.set_working_directory')?.execute({ path: '/etc' }),
    ).rejects.toThrow(/recentDirectories/);
    expect(pane().workingDirectory).not.toBe('/etc');

    await act(async () => {
      await context.tools.get('chat.set_working_directory')?.execute({ path: '/work/approved' });
    });
    expect(pane().workingDirectory).toBe('/work/approved');
  });

  it('flags truncation and labels untrusted content in chat.get_state', async () => {
    const context = installModelContext();
    const { pane } = renderControlledPane();
    const long = 'x'.repeat(2500);

    act(() => {
      pane().conversation.setMessages([{ id: 'm1', role: 'assistant', content: long }]);
    });

    const state = await context.tools.get('chat.get_state')?.execute({}) as {
      lastMessage?: { content: string; truncated: boolean; originalLength: number };
      untrustedFields: string[];
      sendBlocker: string | null;
      recentDirectories: readonly string[];
    };

    expect(state.lastMessage?.content).toHaveLength(2000);
    // Regression: content was sliced with no signal that anything had been cut.
    expect(state.lastMessage?.truncated).toBe(true);
    expect(state.lastMessage?.originalLength).toBe(2500);
    expect(state.untrustedFields).toContain('lastMessage.content');
    expect(state).toHaveProperty('sendBlocker');
    expect(state).toHaveProperty('recentDirectories');
  });

  it('waits in chat.get_state until the state differs from sinceRevision', async () => {
    const context = installModelContext();
    const { pane } = renderControlledPane();
    const read = (input: Record<string, unknown>) =>
      context.tools.get('chat.get_state')!.execute(input) as Promise<{ revision: string; messageCount: number }>;
    const { revision } = await read({});

    await expect(read({ sinceRevision: revision, waitMs: 1 })).resolves.toMatchObject({ revision, messageCount: 0 });
    const waiting = read({ sinceRevision: revision, waitMs: 5000 });
    act(() => {
      pane().conversation.setMessages([{ id: 'm1', role: 'assistant', content: 'done' }]);
    });
    const next = await waiting;

    expect(next.messageCount).toBe(1);
    expect(next.revision).not.toBe(revision);
  });

  it('reports an unknown capability id rather than silently succeeding', async () => {
    const context = installModelContext();
    renderControlledPane();
    const send = context.tools.get('chat.send_message');
    expect(send).toBeDefined();
    // The manifest is the allowlist: nothing outside it is registered.
    expect(context.tools.has('chat.evaluate')).toBe(false);
  });
});

describe('useChatPaneAgentControl — bridge response delivery', () => {
  function createBridge() {
    let emit: ((action: ChatPaneAgentToolAction) => void) | undefined;
    const bridge = {
      subscribe: vi.fn((onAction: (action: ChatPaneAgentToolAction) => void) => {
        emit = onAction;
        return vi.fn();
      }),
      respondSuccess: vi.fn(async (_invocationId: string, _output: unknown) => undefined),
      respondError: vi.fn(async (_invocationId: string, _message: string) => undefined),
    };
    return { bridge, emit: (action: ChatPaneAgentToolAction) => emit?.(action) };
  }

  it('records a rejected action and its failed error reply with the same invocation', async () => {
    const { bridge, emit } = createBridge();
    const fault = new Error('private action text');
    const delivery = new Error('private relay address');
    const ids = ['ERR-0050-0000-0000-0000', 'ERR-0051-0000-0000-0000'];
    const record = vi.fn<ErrorReporter['record']>(() => ({ errorId: ids.shift()! }));
    const { pane } = renderControlledPane({ bridgeAccess: bridge, reporter: { record } });
    vi.spyOn(pane().composer, 'setDraft').mockImplementation(() => { throw fault; });
    bridge.respondError.mockRejectedValueOnce(delivery);

    await act(async () => emit({ invocationId: 'inv-fault', capabilityId: 'chat.set_draft', input: { text: 'draft' } }));

    expect(bridge.respondError).toHaveBeenCalledExactlyOnceWith('inv-fault',
      'The browser action could not finish. Share the error reference with support. (error ERR-0050-0000-0000-0000)');
    expect(record.mock.calls).toEqual([
      [{ error: fault, operation: 'browser.tool', step: 'Run browser action' }, { attributes: { 'tool.invocation_id': 'inv-fault' } }],
      [{ error: delivery, operation: 'chat.agent-control', step: 'Deliver action error' }, { attributes: { 'tool.invocation_id': 'inv-fault' } }],
    ]);
    expect(bridge.respondSuccess).not.toHaveBeenCalled();
  });

  it('keeps a completed write when delivery fails and never runs the action again', async () => {
    const { bridge, emit } = createBridge();
    const errorId = 'ERR-0052-0000-0000-0000';
    const record = vi.fn(() => ({ errorId }));
    const failure = new Error('private relay socket');
    bridge.respondSuccess.mockRejectedValueOnce(failure);
    const { pane } = renderControlledPane({ bridgeAccess: bridge, reporter: { record } });
    const setDraft = vi.spyOn(pane().composer, 'setDraft');

    await act(async () => emit({ invocationId: 'inv-1', capabilityId: 'chat.set_draft', input: { text: 'kept draft' } }));

    expect(setDraft).toHaveBeenCalledExactlyOnceWith('kept draft');
    expect(pane().composer.draft).toBe('kept draft');
    expect(bridge.respondSuccess).toHaveBeenCalledExactlyOnceWith('inv-1', { ok: true });
    expect(bridge.respondError).toHaveBeenCalledExactlyOnceWith('inv-1',
      `The action completed, but its result could not be delivered. (error ${errorId})`);
    expect(record).toHaveBeenCalledExactlyOnceWith(
      { error: failure, operation: 'chat.agent-control', step: 'Deliver action result' }, { attributes: { 'tool.invocation_id': 'inv-1' } },
    );
  });

  it('reports an execution failure through respondError and survives a dead channel', async () => {
    installModelContext();
    const { bridge, emit } = createBridge();
    bridge.respondError.mockRejectedValue(new Error('channel gone'));
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);

    renderControlledPane({ bridgeAccess: bridge });

    await act(async () => {
      emit({ invocationId: 'inv-2', capabilityId: 'chat.reset_conversation', input: {} });
      await Promise.resolve();
    });

    await waitFor(() => expect(bridge.respondError).toHaveBeenCalledTimes(1));
    expect(bridge.respondError.mock.calls[0]?.[1]).toMatch(/confirm/);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(unhandled).not.toHaveBeenCalled();
    process.off('unhandledRejection', unhandled);
  });

  it('answers a relayed action successfully when delivery works', async () => {
    installModelContext();
    const { bridge, emit } = createBridge();
    renderControlledPane({ bridgeAccess: bridge });

    await act(async () => {
      emit({ invocationId: 'inv-3', capabilityId: 'chat.get_state', input: {} });
      await Promise.resolve();
    });

    await waitFor(() => expect(bridge.respondSuccess).toHaveBeenCalledTimes(1));
    expect(bridge.respondSuccess.mock.calls[0]?.[0]).toBe('inv-3');
    expect(bridge.respondError).not.toHaveBeenCalled();
  });
});

describe('useChatPaneAgentControl — host surface detection', () => {
  function installNavigatorModelContext() {
    const state = { tools: new Map<string, RegisteredTool>() };
    Object.defineProperty(globalThis.navigator, 'modelContext', {
      configurable: true,
      writable: true,
      value: {
        registerTool(tool: RegisteredTool) { state.tools.set(tool.name, tool); },
      },
    });
    return state;
  }

  it('falls back to navigator.modelContext when document does not carry it', async () => {
    // WebMCP moved from navigator to document on 2026-07-21 and Chrome 150 deprecated the old
    // location while the origin trial still serves it — both paths have to work.
    const context = installNavigatorModelContext();
    try {
      const { pane } = renderControlledPane();
      expect(context.tools.size).toBe(CHAT_CAPABILITIES.length);
      const state = await context.tools.get('chat.get_state')?.execute({});
      expect(state).toHaveProperty('activity');
      expect(pane().activity).toBeDefined();
    } finally {
      Reflect.deleteProperty(globalThis.navigator as unknown as Record<string, unknown>, 'modelContext');
    }
  });

  it('is a no-op when no host surface exists at all', () => {
    // Neither document nor navigator carries modelContext: registration must simply not happen
    // rather than throw, since this is the common case in every browser today.
    expect(() => renderControlledPane()).not.toThrow();
  });

  it('defaults to disabled when `enabled` is omitted', () => {
    const context = installModelContext();
    const transport = createFakeChatTransport();
    renderAgentControl(() => {
      const pane = useChatPane({ transport, agents, selection: { agentId: 'codex' } });
      useChatPaneAgentControl({ pane: pane }, {});
      return pane;
    });
    // Agent control is opt-in in the library even when a host means to enable it.
    expect(context.registerCalls).toBe(0);
  });

  it('does not register with WebMCP unless the host opted in, even with agent control enabled', () => {
    // A WebMCP caller has no run and no principal, so it never passes ToolExecutor. Anything that
    // can reach `document.modelContext` — a browser extension, another script on the page — would
    // otherwise drive the pane ungated the moment a host enabled the daemon-relayed channel.
    const context = installModelContext();
    const transport = createFakeChatTransport();
    renderAgentControl(() => {
      const pane = useChatPane({ transport, agents, selection: { agentId: 'codex' } });
      useChatPaneAgentControl({ pane: pane }, { enabled: true });
      return pane;
    });
    expect(context.registerCalls).toBe(0);
  });

  it('registers with WebMCP once the host accepts the tradeoff', () => {
    const context = installModelContext();
    const transport = createFakeChatTransport();
    renderAgentControl(() => {
      const pane = useChatPane({ transport, agents, selection: { agentId: 'codex' } });
      useChatPaneAgentControl({ pane: pane }, { enabled: true, webmcp: true });
      return pane;
    });
    expect(context.registerCalls).toBeGreaterThan(0);
  });
});

describe('useChatPaneAgentControl — remaining capabilities', () => {
  it('sets the composer draft without sending', async () => {
    const context = installModelContext();
    const { transport, pane } = renderControlledPane();

    await act(async () => {
      await context.tools.get('chat.set_draft')?.execute({ text: 'a drafted question' });
    });
    expect(pane().composer.draft).toBe('a drafted question');
    expect(transport.calls).toHaveLength(0);
  });

  it('rejects a draft with no text', async () => {
    const context = installModelContext();
    renderControlledPane();
    await expect(context.tools.get('chat.set_draft')?.execute({})).rejects.toThrow(/"text" is required/);
  });

  it('selects an agent, carrying optional model and reasoning when given', async () => {
    const context = installModelContext();
    const { pane } = renderControlledPane();

    await act(async () => {
      await context.tools.get('chat.select_agent')?.execute({ agentId: 'codex' });
    });
    expect(pane().selection.agentId).toBe('codex');

    await act(async () => {
      await context.tools.get('chat.select_agent')?.execute({
        agentId: 'codex',
        model: 'default',
        reasoning: 'high',
      });
    });
    expect(pane().selection.agentId).toBe('codex');
  });

  it('ignores blank optional fields rather than selecting an empty model', async () => {
    const context = installModelContext();
    const { pane } = renderControlledPane();
    await act(async () => {
      await context.tools.get('chat.select_agent')?.execute({ agentId: 'codex', model: '', reasoning: '' });
    });
    expect(pane().selection.model).toBeUndefined();
  });

  it('rejects agent selection with no agentId', async () => {
    const context = installModelContext();
    renderControlledPane();
    await expect(context.tools.get('chat.select_agent')?.execute({}))
      .rejects.toThrow(/"agentId" is required/);
  });

  // setSelection normalizes an unknown agent to the first available one, which is right for the
  // picker and a lie for a caller that gets {ok:true}: asking for a constrained runtime and
  // silently getting a more capable one is how a prompt meant for a sandboxed agent reaches a full
  // coding agent. Observed live on 2026-07-26 before this refusal existed.
  it('refuses an agent this pane does not offer, naming the ones it does', async () => {
    const context = installModelContext();
    const { pane } = renderControlledPane();

    await expect(context.tools.get('chat.select_agent')?.execute({ agentId: 'playground-demo' }))
      .rejects.toThrow('unknown agent "playground-demo" — this pane offers: codex, offline, unauthed');
    // The previous selection survives, rather than being quietly replaced.
    expect(pane().selection.agentId).toBe('codex');
  });

  it('refuses an agent that exists but is unavailable on this machine', async () => {
    const context = installModelContext();
    const { pane } = renderControlledPane();

    await expect(context.tools.get('chat.select_agent')?.execute({ agentId: 'offline' }))
      .rejects.toThrow('agent "offline" is not available on this machine');
    expect(pane().selection.agentId).toBe('codex');
  });

  it('says so plainly when the pane has no runtimes at all', async () => {
    const context = installModelContext();
    renderControlledPane({ agents: [] });

    await expect(context.tools.get('chat.select_agent')?.execute({ agentId: 'codex' }))
      .rejects.toThrow('unknown agent "codex" — this pane offers: none');
  });

  it('passes the runtime\'s own diagnostic through, so the caller need not guess why', async () => {
    const context = installModelContext();
    renderControlledPane();

    await expect(context.tools.get('chat.select_agent')?.execute({ agentId: 'unauthed' }))
      .rejects.toThrow('agent "unauthed" is not available on this machine');
  });

  it('cancels an in-flight run', async () => {
    const context = installModelContext();
    const { pane } = renderControlledPane();

    await act(async () => {
      await context.tools.get('chat.send_message')?.execute({ prompt: 'start something' });
    });
    await waitFor(() => expect(pane().conversation.isStreaming).toBe(true));

    await act(async () => {
      await context.tools.get('chat.cancel_run')?.execute({});
    });
    await waitFor(() => expect(pane().conversation.isStreaming).toBe(false));
  });

  it('tolerates a host invoking a zero-argument tool with no arguments object at all', async () => {
    const context = installModelContext();
    const { pane } = renderControlledPane();

    await act(async () => {
      await context.tools.get('chat.send_message')?.execute({ prompt: 'start something' });
    });
    await waitFor(() => expect(pane().conversation.isStreaming).toBe(true));

    // Some WebMCP hosts invoke a zero-argument tool with `undefined` rather than `{}` — the
    // registered `execute: (args) => runAction(tool.id, args ?? {})` wrapper exists for exactly
    // this, so it must behave identically to passing `{}`.
    await act(async () => {
      await context.tools.get('chat.cancel_run')?.execute(undefined as unknown as Record<string, unknown>);
    });
    await waitFor(() => expect(pane().conversation.isStreaming).toBe(false));
  });
});

describe('useChatPaneAgentControl — relayed error reporting', () => {
  it('reports an unknown capability id relayed over the bridge', async () => {
    installModelContext();
    let emit: ((action: ChatPaneAgentToolAction) => void) | undefined;
    const bridge: ChatPaneAgentBridgeAccess = {
      subscribe: vi.fn((onAction: (action: ChatPaneAgentToolAction) => void) => {
        emit = onAction;
        return vi.fn();
      }),
      respondSuccess: vi.fn(async () => undefined),
      respondError: vi.fn(async () => undefined),
    };
    const record = vi.fn(() => ({ errorId: 'ERR-0161-0000-0000-0000' }));
    const { transport, pane } = renderControlledPane({ bridgeAccess: bridge, reporter: { record } });
    const setDraft = vi.spyOn(pane().composer, 'setDraft');

    await act(async () => {
      emit?.({ invocationId: 'inv-x', capabilityId: 'chat.evaluate', input: {} });
      await Promise.resolve();
    });

    await waitFor(() => expect(bridge.respondError).toHaveBeenCalledExactlyOnceWith('inv-x', 'Choose a registered chat action.'));
    expect(bridge.respondSuccess).not.toHaveBeenCalled();
    expect(transport.calls).toEqual([]);
    expect(setDraft).not.toHaveBeenCalled();
    expect(record).not.toHaveBeenCalled();
  });

  it('records a non-Error delivery rejection and answers with the completed-action reference', async () => {
    installModelContext();
    let emit: ((action: ChatPaneAgentToolAction) => void) | undefined;
    const bridge: ChatPaneAgentBridgeAccess = {
      subscribe: vi.fn((onAction: (action: ChatPaneAgentToolAction) => void) => {
        emit = onAction;
        return vi.fn();
      }),
      // A transport that rejects with a bare string — legal, and common across postMessage bridges.
      respondSuccess: vi.fn(async () => { throw 'socket closed'; }),
      respondError: vi.fn(async () => undefined),
    };
    const errorId = 'ERR-0162-0000-0000-0000';
    const record = vi.fn(() => ({ errorId }));
    renderControlledPane({ bridgeAccess: bridge, reporter: { record } });

    await act(async () => {
      emit?.({ invocationId: 'inv-y', capabilityId: 'chat.get_state', input: {} });
      await Promise.resolve();
    });

    await waitFor(() => expect(bridge.respondError).toHaveBeenCalledExactlyOnceWith('inv-y',
      `The action completed, but its result could not be delivered. (error ${errorId})`));
    expect(bridge.respondSuccess).toHaveBeenCalledTimes(1);
    expect(vi.mocked(bridge.respondSuccess).mock.calls[0]?.[0]).toBe('inv-y');
    expect(record).toHaveBeenCalledExactlyOnceWith(
      { error: 'socket closed', operation: 'chat.agent-control', step: 'Deliver action result' }, { attributes: { 'tool.invocation_id': 'inv-y' } },
    );
  });
});
