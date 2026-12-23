import { describe, expect, it } from 'vitest';
import { parseAgentToRendererMessage } from '../agent-to-renderer.js';
import { A2UI_RENDER_RECEIPT_ACTION } from '../surface-properties.js';

it.each(['createSurface', 'updateComponents'])('reports the reserved action marker in %s validation', kind => {
  const result = parseAgentToRendererMessage({ raw: {
    version: 'v1.0',
    [kind]: { surfaceId: 's1', ...(kind === 'createSurface' ? { catalogId: 'cat' } : {}),
      components: [{ id: 'root', component: 'Button', action: { event: { name: A2UI_RENDER_RECEIPT_ACTION } } }] },
  } });
  expect(result).toMatchObject({
    ok: false, code: 'VALIDATION_FAILED',
    message: expect.stringContaining('RESERVED_ACTION_NAME'),
    path: '/' + kind + '/components/0/action/event/name',
  });
});

describe('parseAgentToRendererMessage — valid envelopes', () => {
  it('parses a minimal createSurface message', () => {
    const result = parseAgentToRendererMessage({ raw: { version: 'v1.0', createSurface: { surfaceId: 's1', catalogId: 'cat' } } });
    expect(result.ok).toBe(true);
  });

  it('parses createSurface with initial components and dataModel', () => {
    const result = parseAgentToRendererMessage({ raw: {
      version: 'v1.0',
      createSurface: {
        surfaceId: 's1',
        catalogId: 'cat',
        components: [{ id: 'root', component: 'Text', text: 'hi' }],
        dataModel: { a: 1 },
        sendDataModel: true,
      },
    } });
    expect(result.ok).toBe(true);
  });

  it('parses updateComponents', () => {
    const result = parseAgentToRendererMessage({ raw: {
      version: 'v1.0',
      updateComponents: { surfaceId: 's1', components: [{ id: 'root', component: 'Text', text: 'hi' }] },
    } });
    expect(result.ok).toBe(true);
  });

  it('parses updateDataModel with and without an explicit path', () => {
    expect(parseAgentToRendererMessage({ raw: { version: 'v1.0', updateDataModel: { surfaceId: 's1', value: { a: 1 } } } }).ok).toBe(true);
    expect(parseAgentToRendererMessage({ raw: { version: 'v1.0', updateDataModel: { surfaceId: 's1', path: '/a', value: 1 } } }).ok).toBe(true);
  });

  it('parses updateDataModel carrying each falsy value the spec allows', () => {
    // `value` is required, but every JSON value is legal content — including the ones a naive
    // presence check confuses with absence. `null` in particular is the spec's own delete verb.
    for (const value of [null, false, 0, '']) {
      expect(parseAgentToRendererMessage({ raw: { version: 'v1.0', updateDataModel: { surfaceId: 's1', path: '/a', value } } }).ok)
        .toBe(true);
    }
  });

  it('parses deleteSurface', () => {
    expect(parseAgentToRendererMessage({ raw: { version: 'v1.0', deleteSurface: { surfaceId: 's1' } } }).ok).toBe(true);
  });

  it('parses callFunction', () => {
    const result = parseAgentToRendererMessage({ raw: {
      version: 'v1.0',
      functionCallId: 'call-1',
      callFunction: { call: 'greetUser', args: { name: 'Ada' } },
    } });
    expect(result.ok).toBe(true);
  });

  it('parses actionResponse with a value, and separately with an error', () => {
    expect(parseAgentToRendererMessage({ raw: { version: 'v1.0', actionId: 'a1', actionResponse: { value: 42 } } }).ok).toBe(true);
    expect(parseAgentToRendererMessage({ raw: { version: 'v1.0', actionId: 'a1', actionResponse: { error: { code: 'E', message: 'bad' } } } }).ok).toBe(true);
  });
});

describe('parseAgentToRendererMessage — adversarial / malformed envelopes', () => {
  it('rejects an envelope missing version entirely', () => {
    const result = parseAgentToRendererMessage({ raw: { deleteSurface: { surfaceId: 's1' } } });
    expect(result).toMatchObject({ ok: false, code: 'MISSING_VERSION' });
  });

  it('rejects an envelope with an unsupported version string', () => {
    const result = parseAgentToRendererMessage({ raw: { version: 'v0.9', deleteSurface: { surfaceId: 's1' } } });
    expect(result).toMatchObject({ ok: false, code: 'UNSUPPORTED_VERSION' });
  });

  it('rejects an envelope with no recognized message-type key ("wrong message-type key")', () => {
    const result = parseAgentToRendererMessage({ raw: { version: 'v1.0', totallyUnknownKey: {} } });
    expect(result).toMatchObject({ ok: false, code: 'NO_MESSAGE_KEY' });
  });

  it('rejects an envelope with two message-type keys at once (ambiguous)', () => {
    const result = parseAgentToRendererMessage({ raw: {
      version: 'v1.0',
      deleteSurface: { surfaceId: 's1' },
      createSurface: { surfaceId: 's2', catalogId: 'cat' },
    } });
    expect(result).toMatchObject({ ok: false, code: 'AMBIGUOUS_MESSAGE' });
  });

  it('rejects createSurface missing its required catalogId', () => {
    const result = parseAgentToRendererMessage({ raw: { version: 'v1.0', createSurface: { surfaceId: 's1' } } });
    expect(result).toMatchObject({ ok: false, code: 'VALIDATION_FAILED' });
  });

  // Regression (2026-07-29 audit). `agent_to_renderer.json` lists `"required": ["surfaceId",
  // "value"]` for this message, but the field was declared `z.unknown()` — and in Zod 3 an
  // `unknown`-typed key is satisfied by a key that is not there at all, because `undefined`
  // inhabits `unknown`. So the one field carrying the actual data was optional in practice.
  it('rejects updateDataModel with no value at all, which the real schema requires', () => {
    const result = parseAgentToRendererMessage({ raw: { version: 'v1.0', updateDataModel: { surfaceId: 's1', path: '/a' } } });
    expect(result).toMatchObject({ ok: false, code: 'VALIDATION_FAILED' });
    // The refusal points at the missing field, not vaguely at the message.
    expect(result.ok ? '' : result.path).toBe('/updateDataModel/value');
  });

  it('rejects an envelope carrying an extra, unknown top-level field alongside a valid message', () => {
    const result = parseAgentToRendererMessage({ raw: { version: 'v1.0', deleteSurface: { surfaceId: 's1' }, extraJunk: true } });
    // "extraJunk" is not one of the 6 known keys, so this is 2 "present keys" by this dispatcher's
    // own reckoning only if extraJunk happened to collide with a known key name (it doesn't) — the
    // real rejection path here is the outer envelope being `.strict()`... but since the dispatcher
    // narrows to deleteSurface's own schema, the extra key is caught by *that* schema's `.strict()`.
    expect(result.ok).toBe(false);
  });

  it('rejects a message body with an unknown extra field (closed schema, e.g. deleteSurface.bogus)', () => {
    const result = parseAgentToRendererMessage({ raw: { version: 'v1.0', deleteSurface: { surfaceId: 's1', bogus: true } } });
    expect(result).toMatchObject({ ok: false, code: 'VALIDATION_FAILED' });
  });

  it('rejects a raw envelope that is not an object at all', () => {
    expect(parseAgentToRendererMessage({ raw: 'not an object' }).ok).toBe(false);
    expect(parseAgentToRendererMessage({ raw: null }).ok).toBe(false);
    expect(parseAgentToRendererMessage({ raw: [1, 2, 3] }).ok).toBe(false);
  });

  it('rejects createSurface with an empty components array (minItems: 1 on the real schema)', () => {
    const result = parseAgentToRendererMessage({ raw: { version: 'v1.0', createSurface: { surfaceId: 's1', catalogId: 'cat', components: [] } } });
    expect(result).toMatchObject({ ok: false, code: 'VALIDATION_FAILED' });
  });

  it('rejects actionResponse carrying both value and error at once', () => {
    const result = parseAgentToRendererMessage({ raw: { version: 'v1.0', actionId: 'a1', actionResponse: { value: 1, error: { code: 'E', message: 'm' } } } });
    expect(result.ok).toBe(false);
  });
});
