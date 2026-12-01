import { describe, expect, it, vi } from 'vitest';
import { CommandRegistry } from '../command-registry.js';

describe('CommandRegistry', () => {
  it('reports empty when argv has no positional token', async () => {
    const registry = new CommandRegistry();
    const result = await registry.dispatch({ argv: ['--json'] });
    expect(result).toEqual({ kind: 'empty' });
  });

  it('reports not-found for an unregistered command name', async () => {
    const registry = new CommandRegistry();
    const result = await registry.dispatch({ argv: ['bogus'] });
    expect(result).toEqual({ kind: 'not-found', name: 'bogus' });
  });

  it('dispatches to a registered handler with the command name removed', async () => {
    const registry = new CommandRegistry();
    const handler = vi.fn();
    registry.add({ name: 'run', handler });
    const result = await registry.dispatch({ argv: ['run', 'start', '--json'] });
    expect(result).toEqual({ kind: 'handled' });
    expect(handler).toHaveBeenCalledWith({ args: ['start', '--json'] });
  });

  it('preserves flags that appear before the command name', async () => {
    const registry = new CommandRegistry();
    const handler = vi.fn();
    registry.add({ name: 'run', handler });
    const result = await registry.dispatch({ argv: ['--verbose', 'run', 'start'] });
    expect(result).toEqual({ kind: 'handled' });
    expect(handler).toHaveBeenCalledWith({ args: ['--verbose', 'start'] });
  });

  it('awaits an async handler', async () => {
    const registry = new CommandRegistry();
    let resolved = false;
    registry.add({ name: 'slow', handler: async () => {
      await Promise.resolve();
      resolved = true;
    } });
    await registry.dispatch({ argv: ['slow'] });
    expect(resolved).toBe(true);
  });

  it('throws when re-registering an already-used command name', () => {
    const registry = new CommandRegistry();
    registry.add({ name: 'run', handler: vi.fn() });
    expect(() => registry.add({ name: 'run', handler: vi.fn() })).toThrow(/already registered/);
  });

  it('uses the first non-flag token without inferring flag values', async () => {
    const registry = new CommandRegistry();
    const handler = vi.fn();
    registry.add({ name: 'run', handler });
    // The registry sees only tokens left after main.ts consumes known globals.
    const result = await registry.dispatch({ argv: ['--daemon-url', 'http://127.0.0.1:4111', 'run'] });
    expect(result).toEqual({ kind: 'not-found', name: 'http://127.0.0.1:4111' });
  });

  it('handles a `--flag=value` token without consuming the following token', async () => {
    const registry = new CommandRegistry();
    const handler = vi.fn();
    registry.add({ name: 'run', handler });
    const result = await registry.dispatch({ argv: ['--daemon-url=http://127.0.0.1:4111', 'run'] });
    expect(result).toEqual({ kind: 'handled' });
    expect(handler).toHaveBeenCalledWith({ args: ['--daemon-url=http://127.0.0.1:4111'] });
  });

});
