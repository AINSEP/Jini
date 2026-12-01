// @vitest-environment jsdom
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { CenteredLoader, Spinner } from '../../components/Loading.js';

describe('Loading primitives', () => {
  it('Spinner shows an optional label with status role', () => {
    render(<Spinner label="Loading files" />);
    expect(screen.getByRole('status').textContent).toBe('Loading files');
  });

  it('CenteredLoader renders a spinner and optional label', () => {
    render(<CenteredLoader label="Bootstrapping" />);
    expect(screen.getByText('Bootstrapping')).toBeTruthy();
  });

  it('CenteredLoader omits the label span when no label is given', () => {
    const { container } = render(<CenteredLoader />);
    expect(container.querySelector('.jini-centered-loader-label')).toBeNull();
  });
});
