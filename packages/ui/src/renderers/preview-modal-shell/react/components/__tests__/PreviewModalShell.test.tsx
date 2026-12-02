import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { type useT } from '../../../../react/i18n.js';
import { PreviewModalShell, type PreviewModalView } from '../PreviewModalShell.js';

const singleView: PreviewModalView[] = [{ id: 'a', label: 'Design system', custom: <p>hi</p> }];
const twoViews: PreviewModalView[] = [
  { id: 'a', label: 'First', custom: <p>one</p> },
  { id: 'b', label: 'Second', custom: <p>two</p> },
];

afterEach(() => {
  document.body.style.overflow = '';
});

/** A translator that is visibly not the key, so the assertion proves the injected hook ran. */
const useQuotingT: typeof useT = () => (key) => `«${key}»`;

describe('PreviewModalShell — shell chrome', () => {
  it('renders the backdrop dialog with title/subtitle', () => {
    render(<PreviewModalShell title="My Preview" subtitle="A subtitle" views={singleView} onClose={vi.fn()} />);
    expect(screen.getByRole('dialog')).toHaveAttribute('aria-label', 'My Preview preview');
    expect(screen.getByText('My Preview')).toBeInTheDocument();
    expect(screen.getByText('A subtitle')).toBeInTheDocument();
  });

  it('omits the subtitle block when not given', () => {
    render(<PreviewModalShell title="My Preview" views={singleView} onClose={vi.fn()} />);
    expect(screen.queryByText('A subtitle')).not.toBeInTheDocument();
  });

  it('closes on clicking the close button', async () => {
    const onClose = vi.fn();
    const user = userEvent.setup();
    render(<PreviewModalShell title="T" views={singleView} onClose={onClose} />);
    await user.click(screen.getByLabelText('Close'));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('closes on clicking the true backdrop', () => {
    const onClose = vi.fn();
    const { container } = render(<PreviewModalShell title="T" views={singleView} onClose={onClose} />);
    fireEvent.click(container.querySelector('[data-preview-modal-backdrop]')!);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('does not close when a click bubbles from inside the modal surface', () => {
    const onClose = vi.fn();
    const { container } = render(<PreviewModalShell title="T" views={singleView} onClose={onClose} />);
    fireEvent.click(container.querySelector('[data-preview-modal]')!);
    expect(onClose).not.toHaveBeenCalled();
  });

  it('closes on Escape', () => {
    const onClose = vi.fn();
    render(<PreviewModalShell title="T" views={singleView} onClose={onClose} />);
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe('PreviewModalShell — tabs', () => {
  it('hides the tab bar for a single view', () => {
    render(<PreviewModalShell title="T" views={singleView} onClose={vi.fn()} />);
    expect(screen.queryByRole('tablist')).not.toBeInTheDocument();
  });

  it('shows tabs for multiple views and switches the active one on click, firing onView', async () => {
    const onView = vi.fn();
    const user = userEvent.setup();
    render(<PreviewModalShell title="T" views={twoViews} onView={onView} onClose={vi.fn()} />);
    expect(onView).toHaveBeenLastCalledWith('a');
    const tabs = screen.getAllByRole('tab');
    expect(tabs).toHaveLength(2);
    expect(tabs[0]).toHaveAttribute('aria-selected', 'true');

    await user.click(tabs[1]!);
    expect(tabs[1]).toHaveAttribute('aria-selected', 'true');
    expect(onView).toHaveBeenLastCalledWith('b');
  });
});

describe('PreviewModalShell — fullscreen toggle', () => {
  it('enters fullscreen via requestFullscreen and reflects it in the fullscreen icon/label', async () => {
    const user = userEvent.setup();
    render(<PreviewModalShell title="T" views={singleView} onClose={vi.fn()} />);

    const stage = document.querySelector('[data-preview-modal-stage]') as HTMLElement;
    stage.requestFullscreen = vi.fn().mockResolvedValue(undefined);

    await user.click(screen.getByLabelText('Fullscreen'));
    expect(stage.requestFullscreen).toHaveBeenCalledTimes(1);
    await screen.findByLabelText('Exit fullscreen');
  });

  it('still flips to fullscreen when requestFullscreen rejects (caught, no unhandled rejection)', async () => {
    const user = userEvent.setup();
    render(<PreviewModalShell title="T" views={singleView} onClose={vi.fn()} />);
    const stage = document.querySelector('[data-preview-modal-stage]') as HTMLElement;
    stage.requestFullscreen = vi.fn().mockRejectedValue(new Error('denied'));

    await user.click(screen.getByLabelText('Fullscreen'));
    await screen.findByLabelText('Exit fullscreen');
  });

  it('falls back to plain state toggling when requestFullscreen is unavailable, and exits via the same button', async () => {
    const user = userEvent.setup();
    render(<PreviewModalShell title="T" views={singleView} onClose={vi.fn()} />);
    await user.click(screen.getByLabelText('Fullscreen'));
    expect(await screen.findByLabelText('Exit fullscreen')).toBeInTheDocument();

    await user.click(screen.getByLabelText('Exit fullscreen'));
    expect(await screen.findByLabelText('Fullscreen')).toBeInTheDocument();
  });
});

describe('PreviewModalShell — headerExtras', () => {
  it('renders headerExtras in the actions row', () => {
    render(<PreviewModalShell title="T" views={singleView} onClose={vi.fn()} headerExtras={<button>Extra</button>} />);
    expect(screen.getByRole('button', { name: 'Extra' })).toBeInTheDocument();
  });
});

describe('PreviewModalShell — content stage states', () => {
  it.each([
    { name: 'no views', views: [] },
    { name: 'omitted custom content', views: [{ id: 'a', label: 'A' }] },
    { name: 'null custom content', views: [{ id: 'a', label: 'A', custom: null }] },
  ])('keeps the shell usable without a custom stage: $name', async ({ views }) => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    const { container } = render(<PreviewModalShell title="Empty" views={views} onClose={onClose} />);
    expect(screen.getByRole('dialog', { name: 'Empty preview' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Fullscreen' })).toBeInTheDocument();
    expect(container.querySelector('[data-preview-modal-stage-custom]')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Close' }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledWith();
  });

  it.each([
    { name: 'zero', custom: 0, expected: '0' },
    { name: 'empty string', custom: '', expected: '' },
  ])('preserves non-null custom content even when falsy: $name', ({ custom, expected }) => {
    const { container } = render(
      <PreviewModalShell title="Falsy content" views={[{ id: 'a', label: 'A', custom }]} onClose={vi.fn()} />,
    );
    const stage = container.querySelector('[data-preview-modal-stage-custom]');
    expect(stage).not.toBeNull();
    expect(stage?.textContent).toBe(expected);
    expect(screen.getByRole('button', { name: 'Fullscreen' })).toBeInTheDocument();
  });

  it('renders a custom stage as-is, alongside the fullscreen toggle', () => {
    render(
      <PreviewModalShell
        title="T"
        views={[{ id: 'a', label: 'A', custom: <div>custom node</div> }]}
        onClose={vi.fn()}
      />,
    );
    expect(screen.getByText('custom node')).toBeInTheDocument();
    expect(screen.getByLabelText('Fullscreen')).toBeInTheDocument();
  });

});

describe('PreviewModalShell — icon overrides', () => {
  it('renders a caller-supplied icon override in place of the default', () => {
    render(
      <PreviewModalShell
        title="T"
        views={singleView}
        onClose={vi.fn()}
        icons={{ close: () => <span data-testid="custom-close-icon" /> }}
      />,
    );
    expect(screen.getByTestId('custom-close-icon')).toBeInTheDocument();
  });
});

describe('PreviewModalShell — injected translator', () => {
  it('renders the translator supplied through useTHook', () => {
    render(<PreviewModalShell title="T" views={singleView} onClose={vi.fn()} useTHook={useQuotingT} />);
    expect(screen.getByRole('dialog', { name: '«{title} preview»' })).toBeInTheDocument();
  });
});
