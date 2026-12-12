import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { ChatMessage } from '../../../core/index.js';
import { ContinueNotices } from '../ContinueNotices.js';

const reply = (inputTokens: number, extra: Partial<ChatMessage> = {}): ChatMessage => ({
  id: 'a1', role: 'assistant', content: 'done', runStatus: 'succeeded', events: [{ kind: 'usage', inputTokens }], ...extra,
});

describe('ContinueNotices', () => {
  it('renders nothing below 200k input tokens', () => {
    const { container } = render(<ContinueNotices messages={[reply(199_999)]} onFork={vi.fn()} onContinueRun={vi.fn()} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('offers Continue in new chat at 200k, forking from the last message, with a why-tooltip', async () => {
    const onFork = vi.fn();
    render(<ContinueNotices messages={[reply(200_000)]} onFork={onFork} />);
    const button = screen.getByRole('button', { name: /Continue in new chat/ });
    expect(button).toHaveAttribute('title', expect.stringContaining('slower'));
    await userEvent.click(button);
    expect(onFork).toHaveBeenCalledWith({ messageId: 'a1' });
  });

  it('stays dismissed until the next 50k step, then returns', async () => {
    const view = render(<ContinueNotices messages={[reply(200_000)]} onFork={vi.fn()} />);
    await userEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByRole('button', { name: /Continue in new chat/ })).toBeNull();
    view.rerender(<ContinueNotices messages={[reply(249_000)]} onFork={vi.fn()} />);
    expect(screen.queryByRole('button', { name: /Continue in new chat/ })).toBeNull();
    view.rerender(<ContinueNotices messages={[reply(250_000)]} onFork={vi.fn()} />);
    expect(screen.getByRole('button', { name: /Continue in new chat/ })).toBeInTheDocument();
  });

  it('shows no new-chat notice when the host offers no fork', () => {
    const { container } = render(<ContinueNotices messages={[reply(300_000)]} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('shows the completed tool-turn count beside a working Continue button', async () => {
    const onContinueRun = vi.fn();
    const capped = reply(1000, { events: [{ kind: 'status', label: 'Step limit', code: 'max_tool_turns', data: { toolTurns: 2 } }] });
    render(<ContinueNotices messages={[capped]} onContinueRun={onContinueRun} />);
    expect(screen.getByText('Stopped after 2 tool turns.')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Continue' }));
    expect(onContinueRun).toHaveBeenCalledTimes(1);
  });

  it('offers Continue on a turn that stopped at the tool-turn cap and calls the send handler', async () => {
    const onContinueRun = vi.fn();
    const capped = reply(1000, { events: [{ kind: 'status', label: 'Step limit', code: 'max_tool_turns' }] });
    render(<ContinueNotices messages={[capped]} onContinueRun={onContinueRun} />);
    expect(screen.getByRole('status').textContent).toBe('Continue');
    await userEvent.click(screen.getByRole('button', { name: 'Continue' }));
    expect(onContinueRun).toHaveBeenCalledTimes(1);
  });

  it('offers no Continue for an ordinary finished turn', () => {
    const { container } = render(<ContinueNotices messages={[reply(10)]} onContinueRun={vi.fn()} />);
    expect(container).toBeEmptyDOMElement();
  });
});
