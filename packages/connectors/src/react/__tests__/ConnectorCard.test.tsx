// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ConnectorCard } from '../ConnectorCard.js';
import { copy, listing } from './fixtures.js';

afterEach(cleanup);

describe('ConnectorCard', () => {
  it('renders title, publisher, verified badge and description', () => {
    render(<ConnectorCard listing={listing({ source: 'curated', publisherName: 'Example Company' })} copy={copy} />);
    expect(screen.getByRole('heading', { name: 'Docs' })).toBeDefined();
    expect(screen.getByText('Example Company')).toBeDefined();
    expect(screen.queryByText(listing().publisher)).toBeNull();
    expect(screen.getByText(copy.verifiedBadge)).toBeDefined();
    expect(screen.getByText('Search the docs')).toBeDefined();
  });

  it('shows the namespace of a registry listing alongside its publisher name', () => {
    const item = listing({ source: 'registry', publisherName: 'Example Company' });
    render(<ConnectorCard listing={item} copy={copy} />);
    expect(screen.getByText('Example Company')).toBeDefined();
    expect(screen.getByText(item.publisher)).toBeDefined();
  });

  it('omits missing publisher copy and falls back for unavailable artwork', () => {
    const card = (iconUrl: string) => <ConnectorCard listing={listing({ iconUrl, source: 'curated' })} copy={copy} />;
    const { container, rerender } = render(card('http://images.example/logo.png'));
    expect(container.querySelector('.jini-connectors-card__publisher')).toBeNull();
    expect(container.querySelector('img')).toBeNull();
    rerender(card('https://user@images.example/logo.png'));
    expect(container.querySelector('img')).toBeNull();
    rerender(card('https://images.example/logo.png'));
    const image = container.querySelector('img')!;
    expect(image.getAttribute('referrerpolicy')).toBe('no-referrer');
    expect(image.hasAttribute('crossorigin')).toBe(false);
    fireEvent.error(image);
    expect(container.querySelector('.jini-connectors-card__icon svg')).not.toBeNull();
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
