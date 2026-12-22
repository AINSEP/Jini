import { describe, expect, it } from 'vitest';
import { KNOWN_TRACKERS, matchTracker, trackerHold } from '../contracts/trackers.js';

describe('known trackers', () => {
  it('lists between 20 and 30 hosts with an optional category', () => {
    const hosts = new Set(KNOWN_TRACKERS.map(tracker => tracker.host));
    expect(hosts.size).toBeGreaterThanOrEqual(20);
    expect(hosts.size).toBeLessThanOrEqual(30);
    for (const tracker of KNOWN_TRACKERS) expect(['functional', 'analytics', 'marketing']).toContain(tracker.category);
  });

  it.each([
    ['https://www.googletagmanager.com/gtm.js?id=x', 'googletagmanager.com'],
    ['//bat.bing.com/bat.js', 'bat.bing.com'],
    ['https://static.hotjar.com/c/hotjar-1.js', 'hotjar.com'],
    ['https://www.facebook.com/tr?id=1', 'facebook.com'],
    ['https://s.pinimg.com/ct/core.js', 's.pinimg.com'],
  ])('matches %s', (src, host) => {
    expect(matchTracker({ src })?.host).toBe(host);
  });

  it.each([
    '/theme/app.js', './bat.bing.com.js', 'https://s.pinimg.com/photo.jpg', 'https://c.bing.com/c.gif',
    'https://www.facebook.com/trips', 'https://nothotjar.com/x.js', 'https://site.example/?u=clarity.ms', 'data:text/plain,hotjar.com',
  ])('does not match %s', src => {
    expect(matchTracker({ src })).toBeUndefined();
  });

  it('holds by default and follows the owner choice', () => {
    const src = 'https://bat.bing.com/bat.js';
    expect(trackerHold({ src })?.category).toBe('marketing');
    expect(trackerHold({ src }, { choices: { 'bat.bing.com': { choice: 'keep' } } })).toBeNull();
    expect(trackerHold({ src }, { choices: { 'bat.bing.com': { choice: 'ask', category: 'analytics' } } })?.category).toBe('analytics');
    expect(trackerHold({ src }, { choices: { 'bat.bing.com': { choice: 'remove' } } })?.category).toBe('');
  });
});
