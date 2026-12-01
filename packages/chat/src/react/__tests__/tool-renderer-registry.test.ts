import { describe, expect, it } from 'vitest';
import { createToolRendererRegistry } from '../tool-renderer-registry.js';

describe('tool-renderer-registry', () => {
  const registry = createToolRendererRegistry({});
  it('registers a renderer and resolves it by name', () => {
    registry.clear({});
    const renderer = () => 'rendered';
    registry.register({ name: 'Bash', renderer: renderer });
    expect(registry.get({ name: 'Bash' })).toBe(renderer);
  });

  it('returns undefined for a name with no registered renderer', () => {
    registry.clear({});
    expect(registry.get({ name: 'Nope' })).toBeUndefined();
  });

  it('re-registering the same name overwrites — last writer wins', () => {
    registry.clear({});
    const first = () => 'first';
    const second = () => 'second';
    registry.register({ name: 'Read', renderer: first });
    registry.register({ name: 'Read', renderer: second });
    expect(registry.get({ name: 'Read' })).toBe(second);
  });

  it('the returned unregister handle removes the renderer it was created for', () => {
    registry.clear({});
    const renderer = () => 'x';
    const unregister = registry.register({ name: 'Grep', renderer: renderer });
    expect(registry.get({ name: 'Grep' })).toBe(renderer);
    unregister();
    expect(registry.get({ name: 'Grep' })).toBeUndefined();
  });

  it('a stale unregister handle is a no-op once a newer registration has replaced it', () => {
    registry.clear({});
    const first = () => 'first';
    const second = () => 'second';
    const unregisterFirst = registry.register({ name: 'Glob', renderer: first });
    registry.register({ name: 'Glob', renderer: second });
    // The stale handle must not delete the newer registration it no longer owns.
    unregisterFirst();
    expect(registry.get({ name: 'Glob' })).toBe(second);
  });

  it('clear() removes every registration', () => {
    registry.clear({});
    registry.register({ name: 'A', renderer: () => 'a' });
    registry.register({ name: 'B', renderer: () => 'b' });
    registry.clear({});
    expect(registry.get({ name: 'A' })).toBeUndefined();
    expect(registry.get({ name: 'B' })).toBeUndefined();
  });
});
