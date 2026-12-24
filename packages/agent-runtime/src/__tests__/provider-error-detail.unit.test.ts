import { describe, expect, it } from 'vitest';
import { providerErrorDetail } from '../providers/response-text.js';

const PHRASE = 'quota spent for this model';

describe('provider error bodies', () => {
  it.each([
    ['OpenAI', { error: { message: PHRASE, type: 'insufficient_quota', param: null, code: 'insufficient_quota' } }],
    ['Anthropic', { type: 'error', error: { type: 'overloaded_error', message: PHRASE } }],
    ['Google', { error: { code: 429, message: PHRASE, status: 'RESOURCE_EXHAUSTED' } }],
    ['Azure', { error: { code: '429', message: PHRASE } }],
    ['OpenRouter', { error: { code: 429, message: PHRASE, metadata: { raw: 'the request text' } } }],
  ])('takes only the message field of a %s body', (_provider, body) => {
    expect(providerErrorDetail({ rawText: JSON.stringify(body) })).toEqual({ detail: PHRASE });
  });

  it.each([
    ['a string error', JSON.stringify({ error: 'the request text' })],
    ['a detail field', JSON.stringify({ detail: [{ msg: 'field required', input: 'the request text' }] })],
    ['a list', JSON.stringify([{ error: { message: PHRASE } }])],
    ['an HTML proxy page', '<html><body><h1>502 Bad Gateway</h1></body></html>'],
    ['plain text', 'upstream timed out on: the request text'],
  ])('marks %s as not written as an error message', (_shape, rawText) => {
    expect(providerErrorDetail({ rawText })).toEqual({ detail: rawText, messageIsOutput: true });
  });
});
