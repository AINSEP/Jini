import { describe, expect, it } from 'vitest';

import { PAGE_CAPABILITIES } from '../index.js';
import { availableCapabilities, findCapability, findCapabilityInputError, type CapabilityDef } from '@jini-ai/core/contracts/capabilities';

/**
 * A synthetic destructive, server-surface capability standing in for a product's own manifest
 * entry (chat-core's real `chat.reset_conversation`/`chat.send_message` play this role in
 * `packages/chat-core/src/__tests__/agentic/chat-capabilities.test.ts`, which exercises the exact
 * same two invariants below against the real combined manifest). This package ships no
 * product-specific capability of its own — PAGE_CAPABILITIES alone has no `requiresConfirmation`
 * entry and no `surface: 'server'` entry — so a synthetic fixture is what proves
 * `availableCapabilities`/the shape checks generalize to ANY manifest, not just this package's.
 */
const DESTRUCTIVE_SERVER_CAPABILITY: CapabilityDef = {
  id: 'test.destructive_server_capability',
  description: 'A synthetic destructive, server-surface capability used to exercise the generic checks below.',
  inputSchema: {
    type: 'object',
    properties: { confirm: { type: 'boolean', description: 'Must be true.' } },
    required: ['confirm'],
    additionalProperties: false,
  },
  risk: 'write',
  surface: 'server',
  requiresConfirmation: true,
};

const ALL: readonly CapabilityDef[] = [DESTRUCTIVE_SERVER_CAPABILITY, ...PAGE_CAPABILITIES];

// Placed here (capability.ts) rather than split across a dedicated page-capabilities.test.ts:
// every it() below validates the generic CapabilityDef shape contract over a combined manifest,
// not a function specific to page-capabilities.ts's own data. page-capabilities.ts has no
// dedicated test file as a result — pre-existing before the 2026-07-26 extraction, not
// introduced by it.
describe('capability manifests', () => {
  it('declares unique ids and a complete shape for every capability', () => {
    const ids = ALL.map((capability) => capability.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const capability of ALL) {
      expect(capability.description.length).toBeGreaterThan(20);
      expect(capability.inputSchema.type).toBe('object');
      // Advertising an open input shape invites callers to send fields nothing validates.
      expect(capability.inputSchema.additionalProperties).toBe(false);
      expect(['read', 'write']).toContain(capability.risk);
      expect(['session', 'server']).toContain(capability.surface);
    }
  });

  it('lists every required field among its declared properties', () => {
    for (const capability of ALL) {
      for (const required of capability.inputSchema.required ?? []) {
        expect(Object.keys(capability.inputSchema.properties)).toContain(required);
      }
    }
  });

  it('gates a destructive capability behind explicit confirmation', () => {
    const confirming = ALL.filter((capability) => capability.requiresConfirmation === true);
    expect(confirming.map((capability) => capability.id)).toEqual([DESTRUCTIVE_SERVER_CAPABILITY.id]);
    for (const capability of confirming) {
      expect(capability.inputSchema.required).toContain('confirm');
      expect(capability.inputSchema.properties['confirm']?.type).toBe('boolean');
    }
  });

  it('never marks a read capability as needing confirmation', () => {
    for (const capability of ALL) {
      if (capability.risk === 'read') expect(capability.requiresConfirmation).toBeUndefined();
    }
  });

  it('allows selectors only for read-only discovery and never allows script', () => {
    for (const capability of PAGE_CAPABILITIES) {
      const properties = Object.keys(capability.inputSchema.properties);
      if (capability.id === 'page.query') {
        expect(capability.risk).toBe('read');
        expect(properties).toEqual(['text', 'selector']);
      } else {
        expect(properties).not.toContain('selector');
      }
      expect(properties).not.toContain('script');
      expect(properties).not.toContain('js');
      expect(capability.surface).toBe('session');
    }
  });
});

describe('availableCapabilities', () => {
  it('hides session-only capabilities when no frontend is connected', () => {
    const withoutSession = availableCapabilities({ capabilities: ALL, hasSession: false });
    expect(withoutSession.every((capability) => capability.surface === 'server')).toBe(true);
    expect(withoutSession.map((capability) => capability.id)).toEqual([DESTRUCTIVE_SERVER_CAPABILITY.id]);
    // No page verb is reachable without a live session — that must fail closed with a distinct
    // "no eligible frontend" answer rather than hanging until a timeout.
    expect(withoutSession.some((capability) => capability.id.startsWith('page.'))).toBe(false);
  });

  it('returns everything when a session is connected', () => {
    expect(availableCapabilities({ capabilities: ALL, hasSession: true })).toHaveLength(ALL.length);
  });
});

describe('findCapability', () => {
  it('resolves a known id and returns undefined for an unknown one', () => {
    expect(findCapability({ capabilities: ALL, id: 'page.highlight' })?.risk).toBe('read');
    expect(findCapability({ capabilities: ALL, id: 'page.evaluate' })).toBeUndefined();
  });
});

describe('findCapabilityInputError', () => {
  const schema = {
    type: 'object' as const,
    properties: {
      element: { type: 'string' },
      count: { type: 'number' },
      confirm: { type: 'boolean' },
      role: { type: 'string', enum: ['button', 'field'] as const },
      tags: { type: 'array' },
    },
    required: ['element'],
    additionalProperties: false as const,
  };
  const capability: CapabilityDef = {
    id: 'test.capability',
    description: 'A capability used to exercise input validation.',
    inputSchema: schema,
    risk: 'read',
    surface: 'session',
  };

  it('accepts input that satisfies the schema', () => {
    expect(findCapabilityInputError({ capability, input: { element: 'a' } })).toBeNull();
    expect(findCapabilityInputError({ capability, input: { element: 'a', count: 1, confirm: true } })).toBeNull();
  });

  it('C46: rejects null objects and non-finite numbers while accepting integers', () => {
    const typed: CapabilityDef = {
      ...capability,
      inputSchema: {
        type: 'object',
        properties: {
          payload: { type: 'object' },
          count: { type: 'integer' },
          amount: { type: 'number' },
        },
        additionalProperties: false,
      },
    };

    // Separate calls ensure an earlier property's error cannot mask another type check.
    expect({
      nullObjectAccepted: findCapabilityInputError({ capability: typed, input: { payload: null } }) === null,
      integerAccepted: findCapabilityInputError({ capability: typed, input: { count: 2 } }) === null,
      fractionAccepted: findCapabilityInputError({ capability: typed, input: { count: 2.5 } }) === null,
      nanAccepted: findCapabilityInputError({ capability: typed, input: { amount: NaN } }) === null,
      infinityAccepted: findCapabilityInputError({ capability: typed, input: { amount: Infinity } }) === null,
    }).toEqual({
      nullObjectAccepted: false,
      integerAccepted: true,
      fractionAccepted: false,
      nanAccepted: false,
      infinityAccepted: false,
    });
  });

  it.each([NaN, Infinity, -Infinity])('names the rejected non-finite number %s', (count) => {
    expect(findCapabilityInputError({ capability, input: { element: 'a', count } }))
      .toBe(`"count" must be a number, received ${String(count)}`);
  });

  it('reports a missing required field', () => {
    expect(findCapabilityInputError({ capability, input: {} })).toBe('"element" is required');
    // Explicitly-undefined is the same as absent, not a supplied value.
    expect(findCapabilityInputError({ capability, input: { element: undefined } })).toBe('"element" is required');
  });

  it('reports unknown fields, singular and plural, sorted', () => {
    expect(findCapabilityInputError({ capability, input: { element: 'a', nope: 1 } }))
      .toBe('unknown argument: nope');
    expect(findCapabilityInputError({ capability, input: { element: 'a', zeta: 1, alpha: 2 } }))
      .toBe('unknown arguments: alpha, zeta');
  });

  it('flags a key inherited from Object.prototype the same as any other unknown key', () => {
    // Regression: `key in properties` walks the whole prototype chain, so a key that happens to
    // be inherited from Object.prototype (`constructor`, `toString`, …) used to read as "known"
    // regardless of whether the schema actually declared it — `'constructor' in {}` is true even
    // on a bare object literal.
    expect(findCapabilityInputError({ capability, input: { element: 'a', constructor: 'x' } }))
      .toBe('unknown argument: constructor');
    expect(findCapabilityInputError({ capability, input: { element: 'a', toString: 'x' } }))
      .toBe('unknown argument: toString');
  });

  it('flags __proto__ as an own key when it arrived via JSON.parse, not the accessor', () => {
    // JSON.parse creates a real own data property named "__proto__" — it does NOT trigger the
    // Object.prototype accessor the way `obj.__proto__ = x` would. `key in properties` still let
    // it through (inherited from Object.prototype, same as constructor above); hasOwnProperty
    // does not.
    const input = JSON.parse('{"element":"a","__proto__":{"polluted":true}}') as Record<string, unknown>;
    expect(Object.keys(input)).toEqual(['element', '__proto__']);
    expect(findCapabilityInputError({ capability, input })).toBe('unknown argument: __proto__');
  });

  it('allows unknown fields when the schema does not close the shape', () => {
    const open: CapabilityDef = {
      ...capability,
      inputSchema: { ...schema, additionalProperties: true },
    };
    expect(findCapabilityInputError({ capability: open, input: { element: 'a', extra: 1 } })).toBeNull();
  });

  it('reports a type mismatch, naming what arrived', () => {
    expect(findCapabilityInputError({ capability, input: { element: 1 } }))
      .toBe('"element" must be a string, received number');
    expect(findCapabilityInputError({ capability, input: { element: 'a', count: 'two' } }))
      .toBe('"count" must be a number, received string');
    expect(findCapabilityInputError({ capability, input: { element: 'a', confirm: 'yes' } }))
      .toBe('"confirm" must be a boolean, received string');
  });

  it('distinguishes an array from a plain object', () => {
    // typeof [] is "object", so an unguarded check would let an array through as an object and
    // vice versa.
    expect(findCapabilityInputError({ capability, input: { element: 'a', tags: ['x'] } })).toBeNull();
    expect(findCapabilityInputError({ capability, input: { element: 'a', tags: { x: 1 } } }))
      .toBe('"tags" must be a array, received object');
  });

  it('enforces a declared enum', () => {
    expect(findCapabilityInputError({ capability, input: { element: 'a', role: 'button' } })).toBeNull();
    expect(findCapabilityInputError({ capability, input: { element: 'a', role: 'admin' } }))
      .toBe('"role" must be one of: button, field');
  });

  it('skips optional fields that were not supplied', () => {
    expect(findCapabilityInputError({ capability, input: { element: 'a', count: undefined } })).toBeNull();
  });

  it('reports the missing field before complaining about anything else', () => {
    // Ordering matters for the message a caller sees: "you forgot X" is more useful than a
    // type complaint about an unrelated field.
    expect(findCapabilityInputError({ capability, input: { count: 'two' } })).toBe('"element" is required');
  });

  it('accepts every shipped capability with valid input', () => {
    expect(
      findCapabilityInputError({ capability: findCapability({ capabilities: ALL, id: DESTRUCTIVE_SERVER_CAPABILITY.id })!, input: { confirm: true } }),
    ).toBeNull();
    expect(findCapabilityInputError({ capability: findCapability({ capabilities: ALL, id: 'page.fill' })!, input: { handle: 'x', text: 'y' } })).toBeNull();
    expect(findCapabilityInputError({ capability: findCapability({ capabilities: ALL, id: 'page.click' })!, input: { handle: 'add-task-button' } })).toBeNull();
  });
});
