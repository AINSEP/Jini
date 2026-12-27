import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import type { ChatMessage } from '../../../core/index.js';
import { assistantContentFromEvents } from '../../../core/index.js';
import { MessageList } from '../MessageList.js';
import { I18nContext } from '../../hooks/context.js';
import { MessageRow } from '../MessageRow.js';
import type { AgentEvent } from "@jini-ai/core/contracts/site/chat-core";

/**
 * @file MessageRow's display props (2026-10-11): `toolCallDisplay`, `showUsageLine`, `showThinking`.
 * Real components and real tool cards; the only inputs are messages.
 */

const use = (id: string, name: string): AgentEvent => ({ kind: 'tool_use', id, name, input: {} });
const result = (toolUseId: string, isError = false): AgentEvent => ({ kind: 'tool_result', toolUseId, content: isError ? 'boom' : 'ok', isError });

function assistant(id: string, events: AgentEvent[], runStatus: NonNullable<ChatMessage['runStatus']> = 'succeeded'): ChatMessage {
  return { id, role: 'assistant', content: assistantContentFromEvents({ events }), runStatus, events };
}

const turn = assistant('turn', [
  { kind: 'text', text: 'Looking. ' },
  use('t1', 'alpha'), result('t1'),
  { kind: 'text', text: 'Now writing. ' },
  use('t2', 'beta'), result('t2', true),
  use('t3', 'gamma'), result('t3'),
  { kind: 'text', text: 'Done.' },
  { kind: 'usage', costUsd: 0.25, durationMs: 2_000 },
]);

/** Tool card titles currently in the DOM, in order. */
function cardTitles(): string[] {
  return [...document.querySelectorAll('.jini-message-tools .op-card')].map((card) => card.textContent ?? '');
}

describe('MessageRow toolCallDisplay', () => {
  it('hidden preserves legacy saved text when the message has no event history', () => {
    const message: ChatMessage = { id: 'legacy', role: 'assistant', content: 'Saved **answer**.', runStatus: 'succeeded' };
    const { container } = render(<MessageRow message={message} runSucceeded toolCallDisplay="hidden" />);
    expect(container.querySelector('.jini-message-content')?.textContent).toBe('Saved answer.');
    expect(screen.getByText('answer', { selector: 'strong' })).toBeInTheDocument();
    expect(cardTitles()).toEqual([]);
    expect(screen.queryByText('A step failed')).toBeNull();
    expect(screen.getByRole('button', { name: 'Copy message' })).toBeInTheDocument();
  });
  it('separates the failure suffix from the tool count for independent styling', () => {
    const { container } = render(<MessageRow message={turn} runSucceeded toolCallDisplay="collapsed" />);
    expect(container.querySelector('.jini-tool-group__label')).toHaveTextContent(/^Used 3 tools$/);
    expect(container.querySelector('.jini-tool-group__failed')).toHaveTextContent('· 1 failed');
    expect(screen.getByRole('button', { name: 'Used 3 tools · 1 failed' })).toHaveAttribute('aria-expanded', 'false');
  });

  it('draws ten rows of a long collapsed turn until the rest are asked for', async () => {
    const events = Array.from({ length: 12 }, (_unused, index) => [use(`c${index}`, `tool_${index}`), result(`c${index}`)]).flat();
    render(<MessageRow message={assistant('long', events)} runSucceeded toolCallDisplay="collapsed" />);
    await userEvent.click(screen.getByRole('button', { name: 'Used 12 tools' }));
    expect(cardTitles()).toHaveLength(10);
    await userEvent.click(screen.getByRole('button', { name: 'Show 2 more' }));
    expect(cardTitles()).toHaveLength(12);
    expect(screen.queryByRole('button', { name: /^Show \d+ more$/ })).toBeNull();
  });

  it('gives a sent message and its reply footer their time on hover', () => {
    const at = Date.UTC(2026, 0, 2, 3, 4, 5);
    const { container } = render(<>
      <MessageRow message={{ id: 'sent', role: 'user', content: 'Go', createdAt: at }} />
      <MessageRow message={{ ...turn, endedAt: at }} runSucceeded />
    </>);
    const time = new Date(at).toLocaleString('en');
    expect(screen.getByText('Go')).toHaveAttribute('title', time);
    expect(container.querySelector('.jini-message-usage')?.getAttribute('title')?.startsWith(time)).toBe(true);
  });

  it('show (default) renders every card where it happened', () => {
    render(<MessageRow message={turn} runSucceeded />);
    expect(cardTitles()).toHaveLength(3);
    expect(document.querySelector('.jini-tool-group')).toBeNull();
  });

  it('collapsed folds the turn into one line that opens and closes on click', async () => {
    const user = userEvent.setup();
    render(<MessageRow message={turn} runSucceeded toolCallDisplay="collapsed" />);
    const toggles = screen.getAllByRole('button', { name: /Used 3 tools/ });
    expect(toggles).toHaveLength(1);
    expect(toggles[0]).toHaveTextContent('Used 3 tools · 1 failed');
    expect(toggles[0]).toHaveAttribute('aria-expanded', 'false');
    expect(cardTitles()).toHaveLength(0);
    // The text on both sides of the folded calls still reads in order.
    expect(screen.getByText('Now writing.')).toBeInTheDocument();

    await user.click(toggles[0]!);
    expect(toggles[0]).toHaveAttribute('aria-expanded', 'true');
    expect(cardTitles()).toHaveLength(3);

    await user.click(toggles[0]!);
    expect(cardTitles()).toHaveLength(0);
  });

  it('shows arguments and outcomes for completed delegated calls without bridge events', async () => {
    const message = assistant('saved', [
      { kind: 'tool_use', id: 'read', name: 'execute_delegated_tool', input: '{"toolId":"record.read","input":{"id":"record-42"}}' },
      { kind: 'tool_result', toolUseId: 'read', content: 'record found', isError: false },
      { kind: 'tool_use', id: 'update', name: 'execute_delegated_tool', input: { toolId: 'record.update', input: { id: 'record-43' } } },
      { kind: 'tool_result', toolUseId: 'update', content: 'record missing', isError: true },
    ]);
    render(<MessageRow message={message} runSucceeded toolCallDisplay="collapsed" />);

    await userEvent.click(screen.getByRole('button', { name: /Used 2 tools/ }));
    await userEvent.click(screen.getByRole('button', { name: /Tool call · Record Read/ }));
    await userEvent.click(screen.getByRole('button', { name: /Tool call · Record Update/ }));
    expect(screen.getByText(/"id": "record-42"/, { selector: 'pre' })).toBeVisible();
    expect(screen.getByText(/"id": "record-43"/, { selector: 'pre' })).toBeVisible();
    expect(screen.getByText('record found', { selector: 'pre' })).toBeVisible();
    expect(screen.getByText('record missing', { selector: '.jini-op-card-detail pre' })).toBeVisible();
  });

  it('collapsed names the running tool live instead of a count', () => {
    const running = assistant('running', [{ kind: 'text', text: 'Working. ' }, use('t1', 'alpha'), result('t1'), use('t2', 'gamma_check')], 'running');
    render(<MessageRow message={running} runStreaming toolCallDisplay="collapsed" />);
    expect(screen.getByRole('button', { name: 'Running Gamma Check…' })).toBeInTheDocument();
  });

  it('groups consecutive tool calls and discloses the original cards and failure count', async () => {
    const user = userEvent.setup();
    const message = assistant('repeated', [
      use('s1', 'search_commands'), result('s1'),
      use('s2', 'search_commands'), result('s2', true),
      use('other', 'unrelated'), result('other'),
      use('s3', 'search_commands'), result('s3'),
    ]);
    render(<MessageRow message={message} runSucceeded toolCallDisplay="collapsed" />);
    await user.click(screen.getByRole('button', { name: /Used 4 tools/ }));
    const repeat = screen.getByRole('button', { name: 'Search Commands ×2 · 1 failed' });
    expect(cardTitles()).toHaveLength(2);
    await user.click(repeat);
    expect(cardTitles()).toHaveLength(4);
    expect(cardTitles().map((title) => title.match(/Search Commands|Unrelated/u)?.[0]))
      .toEqual(['Search Commands', 'Search Commands', 'Unrelated', 'Search Commands']);
  });

  it('hidden hides the recovered failure along with successful calls', () => {
    render(<MessageRow message={turn} runSucceeded toolCallDisplay="hidden" />);
    expect(cardTitles()).toHaveLength(0);
    expect(screen.queryByText('A step failed')).toBeNull();
    expect(screen.getByText('Done.')).toBeInTheDocument();
  });

  it('hidden shows one compact terminal failure with a working disclosure of the existing cards', async () => {
    const user = userEvent.setup();
    const terminal = assistant('terminal', [use('t1', 'alpha'), result('t1', true), use('t2', 'beta'), result('t2', true)]);
    render(<MessageRow message={terminal} runSucceeded toolCallDisplay="hidden" />);
    expect(screen.getAllByText('A step failed')).toHaveLength(1);
    const show = screen.getByRole('button', { name: 'Show' });
    expect(show).toHaveAttribute('aria-expanded', 'false');
    expect(cardTitles()).toHaveLength(0);
    await user.click(show);
    expect(show).toHaveAttribute('aria-expanded', 'true');
    expect(cardTitles()).toHaveLength(2);
    expect(cardTitles()[0]).toContain('Alpha');
    expect(cardTitles()[1]).toContain('Beta');
    // Show reveals the existing cards; each card's own disclosure opens its result.
    for (const name of ['alpha', 'beta']) {
      const card = screen.getByRole('button', { name: new RegExp(name, 'i') });
      expect(card).toHaveAttribute('aria-expanded', 'false');
      await user.click(card);
      expect(card).toHaveAttribute('aria-expanded', 'true');
    }
    expect(screen.getAllByText('boom')).toHaveLength(2);
    for (const error of screen.getAllByText('boom')) expect(error).toBeVisible();
    await user.click(show);
    expect(show).toHaveAttribute('aria-expanded', 'false');
    expect(cardTitles()).toHaveLength(0);
  });

  it.each(['text', 'tool'] as const)('hidden keeps a streaming failure until later %s proves recovery', (recovery) => {
    const events = [use('t1', 'alpha'), result('t1', true)];
    const view = render(<MessageRow message={assistant('stream', events, 'running')} runStreaming toolCallDisplay="hidden" />);
    expect(screen.getByText('A step failed')).toBeInTheDocument();
    const later: AgentEvent[] = recovery === 'text' ? [{ kind: 'text', text: 'Recovered.' }] : [use('t2', 'beta'), result('t2')];
    view.rerender(<MessageRow message={assistant('stream', [...events, ...later], 'running')} runStreaming toolCallDisplay="hidden" />);
    expect(screen.queryByText('A step failed')).toBeNull();
    expect(cardTitles()).toHaveLength(0);
  });

  it('hidden preserves an errored run failure despite partial assistant text', () => {
    const failed = assistant('failed', [use('t1', 'alpha'), result('t1', true), { kind: 'text', text: 'Partial answer.' }], 'failed');
    render(<MessageRow message={failed} toolCallDisplay="hidden" />);
    expect(screen.getByText('A step failed')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Show' })).toHaveAttribute('aria-expanded', 'false');
  });

  it('hidden suppresses a failure followed by a successful tool in the flat layout too', () => {
    const flat: ChatMessage = { ...turn, id: 'flat', content: 'Rewritten by the host.' };
    render(<MessageRow message={flat} runSucceeded toolCallDisplay="hidden" />);
    expect(cardTitles()).toHaveLength(0);
    expect(screen.queryByText('A step failed')).toBeNull();
  });

  it('hidden keeps an unrecovered failure compact when text ordering is unavailable', async () => {
    const user = userEvent.setup();
    const flat = { ...assistant('flat', [use('t1', 'alpha'), result('t1', true)]), content: 'Host text.' };
    render(<MessageRow message={flat} runSucceeded toolCallDisplay="hidden" />);
    expect(screen.getByText('A step failed')).toBeInTheDocument();
    expect(cardTitles()).toHaveLength(0);
    await user.click(screen.getByRole('button', { name: 'Show' }));
    expect(cardTitles()).toHaveLength(1);
    const card = screen.getByRole('button', { name: /alpha/i });
    expect(card).toHaveAttribute('aria-expanded', 'false');
    await user.click(card);
    expect(card).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText('boom')).toBeVisible();
  });

  it.each([false, true])('hidden respects reply boundaries even with host-rewritten text (%s)', async (rewrite) => {
    const user = userEvent.setup();
    const replies = assistant('replies', [
      use('t1', 'alpha'), result('t1', true),
      { kind: 'ext', name: 'user_message', data: { id: 'm1', text: 'Continue.' } },
      use('t2', 'beta'), result('t2'), { kind: 'text', text: 'Second reply recovered.' },
      { kind: 'ext', name: 'user_message', data: { id: 'm2', text: 'Again.' } },
      use('t3', 'gamma'), result('t3', true),
    ]);
    render(<MessageRow message={rewrite ? { ...replies, content: 'Host text.' } : replies} runSucceeded toolCallDisplay="hidden" />);
    expect(screen.getAllByText('A step failed')).toHaveLength(2);
    const shows = screen.getAllByRole('button', { name: 'Show' });
    expect(cardTitles()).toHaveLength(0);
    await user.click(shows[0]!);
    expect(cardTitles()).toHaveLength(1);
    expect(cardTitles()[0]).toContain('Alpha');
    await user.click(shows[1]!);
    expect(cardTitles()).toHaveLength(2);
    expect(cardTitles()[1]).toContain('Gamma');
  });

  it('hidden uses later event text to prove recovery when the host rewrites content', () => {
    const message = { ...assistant('rewritten', [use('t1', 'alpha'), result('t1', true), { kind: 'text', text: 'Recovered.' }]), content: 'Host text.' };
    render(<MessageRow message={message} runSucceeded toolCallDisplay="hidden" />);
    expect(screen.queryByText('A step failed')).toBeNull();
    expect(cardTitles()).toHaveLength(0);
    expect(screen.getByText('Host text.')).toBeInTheDocument();
  });

  it('hidden localizes the failure label and disclosure with the host adapter', () => {
    const dictionary: Record<string, string> = { 'A step failed': 'Une étape a échoué', Show: 'Afficher' };
    render(<I18nContext.Provider value={{ locale: 'fr', t: (key) => dictionary[key] ?? key }}>
      <MessageRow message={assistant('translated', [use('t1', 'alpha'), result('t1', true)])} toolCallDisplay="hidden" />
    </I18nContext.Provider>);
    expect(screen.getByText('Une étape a échoué')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Afficher' })).toHaveAttribute('aria-expanded', 'false');
  });
});

describe('MessageRow retried tool calls (f2: a failure the turn retried successfully)', () => {
  it.each(['postId', 'post_id', 'id', 'slug', 'path', 'file_path'])('keeps a failed write to a different %s red', (key) => {
    const write = (id: string, target: string): AgentEvent => ({ kind: 'tool_use', id, name: 'content_post_update', input: { [key]: target, html: id } });
    const message = assistant('different-targets', [write('a', 'page-a'), result('a', true), write('b', 'page-b'), result('b')]);
    const view = render(<MessageRow message={message} runSucceeded />);
    expect(view.container.querySelector('.jini-op-status-retried')).toBeNull();
    expect(view.container.querySelector('.op-status-error')).not.toBeNull();
    view.rerender(<MessageRow message={message} runSucceeded toolCallDisplay="collapsed" />);
    expect(screen.getByRole('button', { name: 'Used 2 tools · 1 failed' })).toBeInTheDocument();
  });

  it('marks the same target retried even when the corrected payload differs', () => {
    const write = (id: string): AgentEvent => ({ kind: 'tool_use', id, name: 'content_post_update', input: { postId: 'page-a', html: id } });
    const message = assistant('same-target', [write('a'), result('a', true), write('b'), result('b')]);
    const view = render(<MessageRow message={message} runSucceeded />);
    expect(view.container.querySelector('.jini-op-status-retried')).toHaveAttribute('title', 'Retried');
    expect(view.container.querySelector('.op-status-error')).toBeNull();
    view.rerender(<MessageRow message={message} runSucceeded toolCallDisplay="collapsed" />);
    expect(screen.getByRole('button', { name: 'Used 2 tools' })).toBeInTheDocument();
  });

  it('matches delegated wrapper targets inside their nested input', () => {
    const write = (id: string, postId: string): AgentEvent => ({ kind: 'tool_use', id, name: 'mcp__jini__execute_readonly_delegated_tool', input: { toolId: 'content.write', input: { postId } } });
    const message = assistant('nested-target', [write('a', 'page-a'), result('a', true), write('b', 'page-b'), result('b')]);
    const view = render(<MessageRow message={message} runSucceeded />);
    expect(view.container.querySelector('.jini-op-status-retried')).toBeNull();
    expect(view.container.querySelector('.op-status-error')).not.toBeNull();
  });

  it('uses a stable post id when the corrected write changes its slug or id spelling', () => {
    const message = assistant('stable-id', [
      { kind: 'tool_use', id: 'a', name: 'content_post_update', input: { postId: 'page-a', slug: 'bad-slug' } }, result('a', true),
      { kind: 'tool_use', id: 'b', name: 'content_post_update', input: { post_id: 'page-a', slug: 'corrected-slug' } }, result('b'),
    ]);
    const view = render(<MessageRow message={message} runSucceeded />);
    expect(view.container.querySelector('.jini-op-status-retried')).toHaveAttribute('title', 'Retried');
    expect(view.container.querySelector('.op-status-error')).toBeNull();
  });

  it('does not let a targetless success clear a targeted failure', () => {
    const message = assistant('unknown-target', [
      { kind: 'tool_use', id: 'a', name: 'content_post_update', input: { postId: 'page-a' } }, result('a', true),
      use('b', 'content_post_update'), result('b'),
    ]);
    const view = render(<MessageRow message={message} runSucceeded />);
    expect(view.container.querySelector('.jini-op-status-retried')).toBeNull();
    expect(view.container.querySelector('.op-status-error')).not.toBeNull();
  });

  const retriedTurn = assistant('retried', [
    { kind: 'text', text: 'Writing the page. ' },
    use('w1', 'content_post_create'), result('w1', true),
    use('w2', 'content_post_create'), result('w2'),
    use('x1', 'media_list'), result('x1', true),
    { kind: 'text', text: 'Done.' },
  ]);

  it('collapsed counts only the failure with no later success of the same tool', () => {
    render(<MessageRow message={retriedTurn} runSucceeded toolCallDisplay="collapsed" />);
    expect(screen.getByRole('button', { name: 'Used 3 tools · 1 failed' })).toBeInTheDocument();
  });

  it('show renders the retried failure as a neutral "Retried" row, keeps the real failure red, and keeps details expandable', async () => {
    const user = userEvent.setup();
    const { container } = render(<MessageRow message={retriedTurn} runSucceeded />);
    const cards = [...container.querySelectorAll('.jini-message-tools .op-card')];
    expect(cards).toHaveLength(3);
    expect(cards[0]!.querySelector('.op-status-error')).toBeNull();
    expect(cards[0]!.querySelector('.jini-op-status-retried')).toHaveAttribute('title', 'Retried');
    expect(cards[1]!.querySelector('.jini-op-status-ok')).not.toBeNull();
    expect(cards[2]!.querySelector('.op-status-error')).not.toBeNull();
    const head = cards[0]!.querySelector('button.op-card-head')!;
    await user.click(head);
    expect(head).toHaveAttribute('aria-expanded', 'true');
    expect(cards[0]!.querySelector('.op-output')).toHaveTextContent('boom');
  });

  it('the end line counts the same failures as the tool line', () => {
    const finished = { ...retriedTurn, events: [...retriedTurn.events!, { kind: 'usage' as const, costUsd: 0.1 }] };
    render(<MessageRow message={finished} runSucceeded toolCallDisplay="collapsed" />);
    expect(screen.getByRole('button', { name: 'Used 3 tools · 1 failed' })).toBeInTheDocument();
    expect(screen.getByRole('note')).toHaveTextContent('Finished with 1 tool error');
  });

  it('a call id that failed and then succeeded is not failed on its card either', () => {
    const message = assistant('same-id', [use('a', 'alpha'), result('a', true), result('a')]);
    render(<MessageRow message={message} runSucceeded toolCallDisplay="collapsed" />);
    expect(screen.getByRole('button', { name: 'Used 1 tool' })).toBeInTheDocument();
  });

  it('delegated wrapper calls match by their tool id, not the shared wrapper name', () => {
    const wrapper = (id: string, toolId: string): AgentEvent => ({ kind: 'tool_use', id, name: 'mcp__jini__execute_readonly_delegated_tool', input: { toolId, input: {} } });
    const wrapped = assistant('wrapped', [
      wrapper('d1', 'content.read'), result('d1', true),
      wrapper('d2', 'media.list'), result('d2', true),
      wrapper('d3', 'content.read'), result('d3'),
    ]);
    render(<MessageRow message={wrapped} runSucceeded toolCallDisplay="collapsed" />);
    expect(screen.getByRole('button', { name: 'Used 3 tools · 1 failed' })).toBeInTheDocument();
  });
});

describe('MessageRow showUsageLine', () => {
  it('hides usage at earlier reply boundaries as well as the final footer', () => {
    const replies = assistant('split-usage', [
      { kind: 'text', text: 'First answer.' },
      { kind: 'usage', costUsd: 0.25, durationMs: 2_000 },
      { kind: 'ext', name: 'user_message', data: { id: 'follow-up', text: 'Continue please.' } },
      { kind: 'text', text: 'Second answer.' },
      { kind: 'usage', costUsd: 0.5, durationMs: 3_000 },
    ]);
    const view = render(<MessageRow message={replies} runSucceeded />);
    expect([...view.container.querySelectorAll('.jini-message-usage')].map(line => line.textContent?.replace('●', '').trim()))
      .toEqual(['Done · 2s · $0.25', 'Done · 3s · $0.50 · total $0.75']);
    view.rerender(<MessageRow message={replies} runSucceeded showUsageLine={false} />);
    expect(view.container.querySelectorAll('.jini-message-usage')).toHaveLength(0);
    expect(screen.getByText('First answer.')).toBeInTheDocument();
    expect(screen.getByText('Continue please.')).toBeInTheDocument();
    expect(screen.getByText('Second answer.')).toBeInTheDocument();
  });
  it('shows the Done line by default and hides it when off', () => {
    const view = render(<MessageRow message={turn} runSucceeded />);
    expect(document.querySelector('.jini-message-usage')).not.toBeNull();
    view.rerender(<MessageRow message={turn} runSucceeded showUsageLine={false} />);
    expect(document.querySelector('.jini-message-usage')).toBeNull();
  });
});

describe('MessageRow showThinking', () => {
  const thoughtful = assistant('thought', [{ kind: 'thinking', text: 'Weighing the options.' }, { kind: 'text', text: 'Here is the answer.' }]);

  it('hides reasoning by default and shows it folded when on', () => {
    const view = render(<MessageRow message={thoughtful} />);
    expect(screen.queryByText('Weighing the options.')).toBeNull();
    view.rerender(<MessageRow message={thoughtful} showThinking />);
    const details = document.querySelector('details.jini-message-thinking');
    expect(details).not.toBeNull();
    expect(details).toHaveTextContent('Thinking');
    expect(details).toHaveTextContent('Weighing the options.');
    expect(screen.getByText('Here is the answer.')).toBeInTheDocument();
  });
});

describe('MessageList display props', () => {
  it('passes every display prop to its rows', () => {
    render(<MessageList messages={[turn]} toolCallDisplay="hidden" showUsageLine={false} showThinking />);
    expect(cardTitles()).toHaveLength(0);
    expect(screen.queryByText('A step failed')).toBeNull();
    expect(document.querySelector('.jini-message-usage')).toBeNull();
  });
});
