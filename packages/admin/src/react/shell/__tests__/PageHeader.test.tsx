import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { PageHeader } from '../../../shell/components/PageHeader.js';

it('renders a page heading with optional context and an interactive action', () => {
  const save = vi.fn();
  const { container } = render(
    <PageHeader title="Settings" kicker="Workspace" description="Manage preferences"
      actions={<button onClick={save}>Save</button>} />,
  );
  const heading = screen.getByRole('heading', { level: 1, name: 'Settings' });
  expect(heading.closest('header')).toBe(container.firstElementChild);
  expect(screen.getByText('Workspace').nextElementSibling).toBe(heading);
  expect(heading.nextElementSibling).toBe(screen.getByText('Manage preferences'));
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  expect(save).toHaveBeenCalledTimes(1);
});

it('renders only the title when optional content is absent', () => {
  const { container } = render(<PageHeader title="Settings" />);
  expect(container.textContent).toBe('Settings');
  expect(container.querySelectorAll('header p, header button')).toHaveLength(0);
});
