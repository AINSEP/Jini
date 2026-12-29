import { describe, expect, it } from 'vitest';
import { translateToolResultEvent } from '../agent-executor/event-translation.js';
import { extractResultMedia, projectToolResultEvent, resultContent } from '../tool-result-media.js';

describe('projectToolResultEvent', () => {
  it('stores interleaved text and multiple images once without mutating model output', async () => {
    const output = { content: [{ type: 'image', mimeType: 'image/png', data: 'PIXELS_ONE' }, { type: 'text', text: 'middle' }, { type: 'image', mimeType: 'image/jpeg', data: 'PIXELS_TWO' }], caption: 'kept' };
    const result = { executionId: 'e', status: 'completed' as const, output };
    const event = await projectToolResultEvent({ result });
    expect(JSON.parse(event.content)).toEqual({ content: [{ type: 'text', text: 'middle' }], caption: 'kept' });
    expect(event.media).toEqual([output.content[0], output.content[2]]);
    expect(JSON.stringify(event).split('PIXELS_ONE')).toHaveLength(2);
    expect(JSON.stringify(event).split('PIXELS_TWO')).toHaveLength(2);
    expect(resultContent({ result })).toBe(JSON.stringify(output));
  });

  it.each(['denied', 'confirmation-denied', 'timed-out', 'cancelled', 'failed'] as const)('preserves the existing %s status mapping', async status => {
    const result = { executionId: 'e', status };
    expect(await projectToolResultEvent({ result })).toEqual({ content: resultContent({ result }), isError: true });
  });

  it('masks card numbers in recorded output while preserving contact details and record identifiers', async () => {
    const output = {
      cardNumber: 4111111111111111,
      text: '4111 1111 1111 1111, owner@example.test, +1 212 555 0123',
      records: [{ id: 4111111111111111 }, { id: '41111111-1111-1111-1234-123456789012' }],
    };
    const result = { executionId: 'e', status: 'completed' as const, output };
    const event = await projectToolResultEvent({ result });
    expect(JSON.parse(event.content)).toEqual({
      ...output,
      cardNumber: '[REDACTED:credit_card]',
      text: '[REDACTED:credit_card], owner@example.test, +1 212 555 0123',
    });
    expect(JSON.parse(resultContent({ result }))).toEqual(output);
  });

  it('masks card numbers in both fields of a recorded failure', async () => {
    const result = { executionId: 'e', status: 'failed', error: 'Could not process 4111-1111-1111-1111' } as const;
    const masked = 'Could not process [REDACTED:credit_card]';
    expect(await projectToolResultEvent({ result })).toEqual({ content: masked, isError: true, errorMessage: masked });
    expect(resultContent({ result })).toBe(result.error);
  });

  it('preserves explicit MCP errors without changing the envelope', async () => {
    expect(await projectToolResultEvent({ result: { executionId: 'e', status: 'completed', output: { content: [{ type: 'text', text: 'failure' }], isError: true } } })).toEqual({ content: '{"content":[{"type":"text","text":"failure"}],"isError":true}', isError: true });
  });

  it('preserves the canonical failure stage on pre-handler command validation errors', async () => {
    const result = { executionId: 'e', status: 'failed', errorKind: 'validation', error: 'change page', failureStage: 'invalid_command_arguments' } as const;
    expect(await projectToolResultEvent({ result })).toEqual({ content: 'change page', isError: true, errorMessage: 'change page', failureStage: 'invalid_command_arguments' });
  });
});

describe('extractResultMedia', () => {
  it('extracts a well-formed image block and removes it from the remainder', () => {
    const output = {
      content: [
        { type: 'text', text: 'here is your image' },
        { type: 'image', mimeType: 'image/png', data: 'AAAA' },
      ],
    };
    const { remainder, media } = extractResultMedia({ output: output });

    expect(media).toEqual([{ type: 'image', mimeType: 'image/png', data: 'AAAA' }]);
    expect(remainder).toEqual({ content: [{ type: 'text', text: 'here is your image' }] });
  });

  it('keeps an image block\'s optional string title and href for the chat caption and link, and drops non-string ones', () => {
    const output = {
      content: [
        { type: 'image', mimeType: 'image/webp', data: 'AAAA', title: 'Sunset hero', href: '/m/sunset-hero/original.png' },
        { type: 'image', mimeType: 'image/webp', data: 'BBBB', title: 42, href: { evil: true } },
      ],
    };
    const { media } = extractResultMedia({ output });

    expect(media).toEqual([
      { type: 'image', mimeType: 'image/webp', data: 'AAAA', title: 'Sunset hero', href: '/m/sunset-hero/original.png' },
      { type: 'image', mimeType: 'image/webp', data: 'BBBB' },
    ]);
  });

  it('extracts multiple image blocks in arrival order, interleaved with text', () => {
    const output = {
      content: [
        { type: 'image', mimeType: 'image/png', data: 'FIRST' },
        { type: 'text', text: 'middle' },
        { type: 'image', mimeType: 'image/jpeg', data: 'SECOND' },
      ],
    };
    const { media } = extractResultMedia({ output: output });
    expect(media).toEqual([
      { type: 'image', mimeType: 'image/png', data: 'FIRST' },
      { type: 'image', mimeType: 'image/jpeg', data: 'SECOND' },
    ]);
  });

  it('returns the identical reference for a plain (non-envelope) output — the common case', () => {
    const output = { posts: [{ id: 'p1' }], total: 1 };
    const result = extractResultMedia({ output: output });
    expect(result.remainder).toBe(output);
    expect(result.media).toEqual([]);
  });

  it('returns the identical reference when content has no image blocks', () => {
    const output = { content: [{ type: 'text', text: 'ok' }] };
    const result = extractResultMedia({ output: output });
    expect(result.remainder).toBe(output);
    expect(result.media).toEqual([]);
  });

  it('drops a malformed image block (missing data) rather than throwing or including it', () => {
    const output = { content: [{ type: 'image', mimeType: 'image/png' }] };
    const { remainder, media } = extractResultMedia({ output: output });
    expect(media).toEqual([]);
    // Not extracted, so it stays in the remainder for whatever downstream handling would apply.
    expect(remainder).toEqual(output);
  });

  it('drops a malformed image block (non-string mimeType) rather than throwing', () => {
    const output = { content: [{ type: 'image', mimeType: 42, data: 'AAAA' }] };
    expect(extractResultMedia({ output: output }).media).toEqual([]);
  });

  it('handles every non-envelope input shape without throwing', () => {
    expect(extractResultMedia({ output: undefined })).toEqual({ remainder: undefined, media: [] });
    expect(extractResultMedia({ output: null })).toEqual({ remainder: null, media: [] });
    expect(extractResultMedia({ output: 'a string result' })).toEqual({ remainder: 'a string result', media: [] });
    expect(extractResultMedia({ output: 42 })).toEqual({ remainder: 42, media: [] });
    expect(extractResultMedia({ output: [1, 2, 3] })).toEqual({ remainder: [1, 2, 3], media: [] });
    expect(extractResultMedia({ output: { content: 'not-an-array' } })).toEqual({ remainder: { content: 'not-an-array' }, media: [] });
  });

  it('never collects a text block into media, even though it is a recognized envelope shape', () => {
    const output = { content: [{ type: 'text', text: 'plain text result' }] };
    expect(extractResultMedia({ output: output }).media).toEqual([]);
  });

  it('preserves every other field on the output object when rebuilding the remainder', () => {
    const output = { content: [{ type: 'image', mimeType: 'image/png', data: 'AAAA' }], structuredContent: { ok: true } };
    const { remainder } = extractResultMedia({ output: output });
    expect(remainder).toEqual({ content: [], structuredContent: { ok: true } });
  });
});

describe('projectToolResultEvent credential masking', () => {
  it('records a large ordinary result unchanged and masks only credentials', async () => {
    const rows = Array.from({ length: 2000 }, (_, index) => ({
      id: `row-${index}`, email: `person${index}@example.com`, updatedAt: 1_700_000_000_000 + index, nextPageToken: 'page-2',
    }));
    const ordinary = await projectToolResultEvent({ result: { executionId: 'e', status: 'completed', output: { rows } } });
    expect(ordinary.content).toBe(JSON.stringify({ rows }));

    const secret = await projectToolResultEvent({ result: { executionId: 'e', status: 'completed', output: { password: 'hunter2', name: 'ok' } } });
    expect(secret.content).not.toContain('hunter2');
    expect(secret.content).toContain('"name":"ok"');
  });
});

it('records masked payment cards and readable contact and record fields', async () => {
  const output = {
    formatted: '4111 1111 1111 1111',
    dashed: '4111-1111-1111-1111',
    plain: '4111111111111111',
    cardNumber: 4111111111111111,
    email: 'person@example.com',
    phone: '+1 (415) 555-1234',
    uuid: 'a1111111-4111-4111-8111-411111111111',
    numericId: 4111111111111111,
  };
  const result = await projectToolResultEvent({ result: { executionId: 'e', status: 'completed', output } });
  const mask = '[REDACTED:credit_card]';
  expect(result.content).toBe(JSON.stringify({ ...output, formatted: mask, dashed: mask, plain: mask, cardNumber: mask }));
});

it('masks cards in translated receipt text and errors while retaining record identifiers', () => {
  const content = '{"id":4111111111111111,"ref":"41111111-1111-1111-1234-123456789012","card":"4111 1111 1111 1111","email":"owner@example.test","phone":"+1 212 555 0123"}';
  const errorMessage = 'Could not process 4111-1111-1111-1111';
  expect(translateToolResultEvent({ rawEvent: { content, errorMessage, toolUseId: 'e', isError: true } })).toEqual({
    kind: 'agent',
    payload: {
      type: 'tool_result',
      toolUseId: 'e',
      content: content.replace('4111 1111 1111 1111', '[REDACTED:credit_card]'),
      errorMessage: 'Could not process [REDACTED:credit_card]',
      isError: true,
    },
  });
});
