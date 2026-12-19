// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ConnectorCard } from '../ConnectorCard.js';
import { copy, listing } from './fixtures.js';

afterEach(cleanup);

describe('ConnectorCard', () => {
  it('renders title, publisher, verified badge and description', () => {
    render(<ConnectorCard listing={listing()} copy={copy} />);
    expect(screen.getByRole('heading', { name: 'Docs' })).toBeDefined();
    expect(screen.getByText('com.acme')).toBeDefined();
    expect(screen.getByText(copy.verifiedBadge)).toBeDefined();
    expect(screen.getByText('Search the docs')).toBeDefined();
  });

  it('marks an unverified publisher as community', () => {
    render(<ConnectorCard listing={listing({ verifiedPublisher: false })} copy={copy} />);
    const badge = screen.getByText(copy.communityBadge);
    expect(badge.getAttribute('data-verified')).toBe('false');
  });

  it('omits an empty description', () => {
    const { container } = render(<ConnectorCard listing={listing({ description: '' })} copy={copy} />);
    expect(container.querySelector('.jini-connectors-card__description')).toBeNull();
  });

  it('connects from the idle action', () => {
    const onConnect = vi.fn();
    const item = listing();
    render(<ConnectorCard listing={item} copy={copy} onConnect={onConnect} />);
    fireEvent.click(screen.getByRole('button', { name: copy.connectAction }));
    expect(onConnect).toHaveBeenCalledExactlyOnceWith(item);
  });

  it('shows a disabled action while connecting', () => {
    render(<ConnectorCard listing={listing()} copy={copy} state="connecting" />);
    const button = screen.getByRole('button', { name: copy.connectingAction }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
  });

  it('shows connected state and disconnects by installed id', () => {
    const onDisconnect = vi.fn();
    render(<ConnectorCard listing={listing()} copy={copy} state="connected" installedId="docs-server" onDisconnect={onDisconnect} />);
    expect(screen.getByText(copy.connectedStatus)).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: copy.disconnectAction }));
    expect(onDisconnect).toHaveBeenCalledExactlyOnceWith('docs-server');
  });

  it('renders no disconnect action without an installed id', () => {
    render(<ConnectorCard listing={listing()} copy={copy} state="connected" />);
    expect(screen.queryByRole('button', { name: copy.disconnectAction })).toBeNull();
  });

  it('links the sign-in when the host knows the URL', () => {
    render(<ConnectorCard listing={listing()} copy={copy} state="needs_auth" authUrl="https://auth.example/start" />);
    const link = screen.getByRole('link', { name: copy.needsAuthStatus });
    expect(link.getAttribute('href')).toBe('https://auth.example/start');
    expect(link.getAttribute('rel')).toContain('noreferrer');
  });

  it('shows plain sign-in text without a URL', () => {
    render(<ConnectorCard listing={listing()} copy={copy} state="needs_auth" />);
    expect(screen.getByText(copy.needsAuthStatus)).toBeDefined();
  });
});
