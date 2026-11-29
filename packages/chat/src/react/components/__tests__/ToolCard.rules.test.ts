import { describe, expect, it } from 'vitest';
import { toolRowTarget } from '../ToolCard.rules.js';

describe('toolRowTarget', () => {
  it('names a plugin call by its plugin id, not by the plugin family', () => {
    expect(toolRowTarget({ input: { family: 'agent-plugin', pluginId: 'composio', enabled: true } })).toBe('composio');
  });
});

it('keeps the operation target readable when a JSON-looking result is truncated', () => {
  expect(toolRowTarget({ input: { entityType: 'article' }, resultContent: '{"title":"Half-written' })).toBe('article');
});

describe('toolRowTarget batch and bare-string inputs', () => {
  it('names a batch of readable strings by its first member and the count of the rest', () => {
    expect(toolRowTarget({ input: { paths: ['index.html', 'about.html'] } })).toBe('index.html +1');
  });

  it('counts a single-member batch whose member names nothing as "1 item"', () => {
    expect(toolRowTarget({ input: { items: [42] } })).toBe('1 item');
  });

  it('counts a batch whose first member is a number or an opaque id, without showing either', () => {
    expect(toolRowTarget({ input: { items: [7, 8] } })).toBe('2 items');
    expect(toolRowTarget({ input: ['30127d31-0000-4000-8000-000000000000', 'x'] })).toBe('2 items');
  });

  it('shows a readable bare-string input and hides an empty or opaque one', () => {
    expect(toolRowTarget({ input: 'notes.md' })).toBe('notes.md');
    expect(toolRowTarget({ input: '' })).toBeUndefined();
    expect(toolRowTarget({ input: '30127d31-0000-4000-8000-000000000000' })).toBeUndefined();
  });
});
