import { describe, expect, it } from 'vitest';
import { COLLAPSED_DETAIL_MAX_CHARS, describeCollapsedToolCall, describeToolCallDetail } from '../index.js';

/**
 * Every tool row in the chat expands to show what the agent sent and what came back — including a
 * call still waiting on its result (an `assistant_ask_choice` waiting on the person's answer), a CLI
 * built-in (WebFetch, Grep, …), and a call whose run ended before it returned.
 */
describe('describeToolCallDetail', () => {
  it('pretty-prints an object input and shows a pending call as waiting', () => {
    const detail = describeToolCallDetail({ input: { title: 'Rebuild', options: [{ value: 'pages' }] } }, { runStreaming: true });
    expect(detail).toEqual({
      inputText: JSON.stringify({ title: 'Rebuild', options: [{ value: 'pages' }] }, null, 2),
      outputText: null,
      noteKey: 'Waiting for the result or answer…',
    });
  });

  it('shows the answer a card tool returned once it has one, re-indented', () => {
    const detail = describeToolCallDetail({ input: { title: 'Pick' }, result: { content: '{"selected":"pages"}', isError: false } }, { runSucceeded: true });
    expect(detail.outputText).toBe(JSON.stringify({ selected: 'pages' }, null, 2));
    expect(detail.noteKey).toBeNull();
  });

  it('shows a refused-arguments protocol error in plain words, without the argument contract', () => {
    const raw = 'invalid arguments for theme_read_file: change `path`: Expected string. Accepted arguments: {"path":{"type":"string"}}';
    const detail = describeToolCallDetail({ input: { path: 3 }, result: { content: raw, isError: true } });
    // The argument that was wrong stays visible below the sentence.
    expect(detail.outputText).toBe('This step did not run because the assistant sent details the tool could not use. It usually corrects itself and tries again.\ninvalid arguments for theme_read_file: change `path`: Expected string.');
    expect(describeCollapsedToolCall({ input: { path: 3 }, result: { content: raw, isError: true } })).not.toContain('Accepted arguments');
  });

  it('cuts the argument contract from a line with a very long run of spaces without stalling', () => {
    const line = `invalid arguments for t: change \`path\`:${' '.repeat(50_000)}Expected string`;
    const detail = describeToolCallDetail({ input: undefined, result: { content: `${line}; Accepted arguments: {}`, isError: true } }, { maxChars: 100_000 });
    expect(detail.outputText?.split('\n')[1]).toBe(line);
  });

  it('copy diagnostic redacts without changing the C130 display wording', () => {
    const key = 'sk-' + 'AbCdEf0123456789'.repeat(2);
    const raw = `invalid arguments for assistant_ask_choice: change \`options\`: Expected array. token ${key}`;
    const result = { content: raw, isError: true };
    // Default and explicit display keep the plain-words substitution, with the failing line redacted under it.
    const sentence = 'This step did not run because the assistant sent details the tool could not use. It usually corrects itself and tries again.';
    const shown = describeToolCallDetail({ input: undefined, result }).outputText;
    expect(shown?.startsWith(`${sentence}\ninvalid arguments for assistant_ask_choice: change \`options\`: Expected array.`)).toBe(true);
    expect(shown).not.toContain(key);
    expect(describeToolCallDetail({ input: undefined, result }, { resultPresentation: 'display' }).outputText).toBe(shown);
    // The diagnostic keeps the protocol text but still passes the same redactor and cap.
    const copy = describeToolCallDetail({ input: undefined, result }, { resultPresentation: 'copy-diagnostic' });
    expect(copy.outputText).toContain('change `options`: Expected array.');
    expect(copy.outputText).not.toContain(key);
    expect(copy.inputText).toBeNull();
    const capped = describeToolCallDetail({ input: undefined, result }, { resultPresentation: 'copy-diagnostic', maxChars: 20 });
    expect(capped.outputText).toHaveLength(20);
  });

  it('does not reword a successful result that merely starts with the same words', () => {
    const detail = describeToolCallDetail({ input: {}, result: { content: 'invalid arguments for the note you wrote', isError: false } });
    expect(detail.outputText).toBe('invalid arguments for the note you wrote');
  });

  it.each(['', '[tool error] ', 'Error: ', 'HTTP 422: TOOL_EXECUTION_FAILED: '])(
    'shows a disconnected-page error (prefix %j) in plain words and keeps the original for copy diagnostics',
    (prefix) => {
      const raw = `${prefix}frontend_disconnected (retryable): ask the user to reload the tab, then call the tool again.`;
      const required = { input: {}, result: { content: raw, isError: true } };
      const sentence = 'The page this step needed was not connected, so the step may not have finished. If this keeps happening, reload the page.';
      expect(describeToolCallDetail(required).outputText).toBe(sentence);
      expect(describeCollapsedToolCall(required)).toBe(`{}\n${sentence}`);
      expect(describeToolCallDetail(required, { resultPresentation: 'copy-diagnostic' }).outputText).toBe(raw);
    },
  );

  it('keeps the reference when translating a wrapped disconnected-page refusal', () => {
    const reference = '(error ERR-1234-5678-90AB-CDEF)';
    const raw = 'Error: HTTP 422: TOOL_EXECUTION_FAILED: frontend_disconnected (retryable): retry. ' + reference;
    const required = { input: {}, result: { content: raw, isError: true } };
    expect(describeToolCallDetail(required).outputText).toBe(
      'The page this step needed was not connected, so the step may not have finished. If this keeps happening, reload the page. ' + reference);
    expect(describeToolCallDetail(required, { resultPresentation: 'copy-diagnostic' }).outputText).toBe(raw);
  });

  it('leaves a successful or merely mentioning result with the disconnect code unchanged', () => {
    const success = 'frontend_disconnected (retryable): quoted in a log file';
    expect(describeToolCallDetail({ input: {}, result: { content: success, isError: false } }).outputText).toBe(success);
    const mention = 'grep matched: frontend_disconnected (retryable): in daemon.log';
    expect(describeToolCallDetail({ input: {}, result: { content: mention, isError: true } }).outputText).toBe(mention);
  });

  it('shows the message and reference of a refusal and keeps the protocol code for copying', () => {
    const message = 'The record could not be found. (error ERR-1234-5678-90AB-CDEF)';
    const raw = `HTTP 400: BAD_REQUEST: ${message}`;
    const required = { input: undefined, result: { content: raw, isError: true } };
    expect(describeToolCallDetail(required).outputText).toBe(message);
    expect(describeToolCallDetail(required, { resultPresentation: 'copy-diagnostic' }).outputText).toBe(raw);
  });

  it('shows a refusal with no protocol code and keeps the status for copying', () => {
    const message = 'Please sign in. (error ERR-1234-5678-90AB-CDEF)';
    const raw = 'HTTP 401: ' + message;
    const required = { input: undefined, result: { content: raw, isError: true } };
    expect(describeToolCallDetail(required).outputText).toBe(message);
    expect(describeToolCallDetail(required, { resultPresentation: 'copy-diagnostic' }).outputText).toBe(raw);
  });

  it('keeps an error result visible as the output', () => {
    const detail = describeToolCallDetail({ input: { url: 'https://x.test' }, result: { content: 'fetch failed: 404', isError: true } });
    expect(detail.outputText).toBe('fetch failed: 404');
    expect(detail.noteKey).toBeNull();
  });

  it('notes an error result that carried no message', () => {
    const detail = describeToolCallDetail({ input: {}, result: { content: '  ', isError: true } });
    expect(detail.outputText).toBeNull();
    expect(detail.noteKey).toBe('Failed without an error message.');
  });

  it('notes a successful result that carried no output', () => {
    const detail = describeToolCallDetail({ input: {}, result: { content: '', isError: false } });
    expect(detail.outputText).toBeNull();
    expect(detail.noteKey).toBe('Finished with no output.');
  });

  it('notes a run that ended before the call returned', () => {
    expect(describeToolCallDetail({ input: {} }).noteKey).toBe('The run ended before this call returned a result.');
  });

  it('notes a finished run that recorded no result for the call', () => {
    expect(describeToolCallDetail({ input: {} }, { runSucceeded: true }).noteKey).toBe('No result was recorded for this call.');
  });

  it('prefers the waiting note over the run outcome while the run is still streaming', () => {
    expect(describeToolCallDetail({ input: {} }, { runStreaming: true, runSucceeded: false }).noteKey).toBe('Waiting for the result or answer…');
  });

  it('shows a string input as given, re-indenting it only when it is a JSON object', () => {
    expect(describeToolCallDetail({ input: 'raw text' }).inputText).toBe('raw text');
    expect(describeToolCallDetail({ input: '{"a":1}' }).inputText).toBe(JSON.stringify({ a: 1 }, null, 2));
  });

  it('serializes a scalar input', () => {
    expect(describeToolCallDetail({ input: 42 }).inputText).toBe('42');
    expect(describeToolCallDetail({ input: false }).inputText).toBe('false');
  });

  it('shows no input for a missing or unserializable one', () => {
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    expect(describeToolCallDetail({ input: null }).inputText).toBeNull();
    expect(describeToolCallDetail({ input: undefined }).inputText).toBeNull();
    expect(describeToolCallDetail({ input: circular }).inputText).toBeNull();
    expect(describeToolCallDetail({ input: () => 1 }).inputText).toBeNull();
  });

  it('redacts credentials in both the input and the output with the chat text policy', () => {
    const key = 'sk-' + 'AbCdEf0123456789'.repeat(2);
    const detail = describeToolCallDetail({ input: { apiKey: key }, result: { content: `saved ${key}`, isError: false } });
    expect(detail.inputText).not.toContain(key);
    expect(detail.inputText).toContain('[token removed]');
    expect(detail.outputText).toBe('saved [token removed]');
  });

  it('redacts a secret before applying the cap, so a cut never leaves part of the secret visible (G19)', () => {
    const syntheticSecret = 'sk-' + 'SyntheticSecret0123456789'.repeat(2);
    const detail = describeToolCallDetail({ input: `token ${syntheticSecret}`, result: { content: `saved ${syntheticSecret}`, isError: false } }, { maxChars: 25 });
    expect(detail.inputText).toBe('token [token removed]');
    expect(detail.outputText).toBe('saved [token removed]');
    expect(JSON.stringify(detail)).not.toMatch(/SyntheticSecret|sk-/);
  });

  it('uses an injected redactor instead of the default policy', () => {
    const detail = describeToolCallDetail({ input: 'abc', result: { content: 'def', isError: false } }, { redact: ({ text }) => ({ text: text.toUpperCase(), secretRedacted: false, count: 0 }) });
    expect(detail.inputText).toBe('ABC');
    expect(detail.outputText).toBe('DEF');
  });

  it('truncates an input or output longer than the cap with an ellipsis', () => {
    const detail = describeToolCallDetail({ input: 'x'.repeat(30), result: { content: 'y'.repeat(30), isError: false } }, { maxChars: 10 });
    expect(detail.inputText).toBe('x'.repeat(9) + '…');
    expect(detail.outputText).toBe('y'.repeat(9) + '…');
  });

  it('leaves text at exactly the cap untouched', () => {
    expect(describeToolCallDetail({ input: 'x'.repeat(10) }, { maxChars: 10 }).inputText).toBe('x'.repeat(10));
  });
});

describe('describeCollapsedToolCall', () => {
  it('joins the input and the output, each capped at the collapsed limit', () => {
    const text = describeCollapsedToolCall({ input: { element: 'a' }, result: { content: 'y'.repeat(5_000) } });
    expect(text).toBe(`${JSON.stringify({ element: 'a' }, null, 2)}\n${'y'.repeat(COLLAPSED_DETAIL_MAX_CHARS - 1)}…`);
  });

  it('falls back to the note when there is no output, and to the output alone when the input has no JSON form', () => {
    expect(describeCollapsedToolCall({ input: undefined }, { runSucceeded: true })).toBe('No result was recorded for this call.');
    expect(describeCollapsedToolCall({ input: null, result: { content: 'ok' } })).toBe('ok');
  });

  it('honours an explicit cap and the redactor', () => {
    expect(describeCollapsedToolCall({ input: 'abcdef', result: { content: 'ok' } }, { maxChars: 3 })).toBe('ab…\nok');
    expect(describeCollapsedToolCall({ input: 'key', result: { content: 'ok' } }, { redact: ({ text }) => ({ text: text.toUpperCase(), secretRedacted: false, count: 0 }) })).toBe('KEY\nOK');
  });
});

it('keeps interruption diagnostics beside an explicit unconfirmed outcome', () => {
  const required = { input: undefined, result: { content: 'Connection closed', outcome: 'unknown' as const } };
  expect(describeToolCallDetail(required)).toEqual({
    inputText: null, outputText: 'Connection closed', noteKey: 'The tool did not confirm whether the call completed.',
  });
  expect(describeCollapsedToolCall(required)).toBe('Connection closed\nThe tool did not confirm whether the call completed.');
});

it('summarizes long structured output by size while retaining the redacted expanded detail', () => {
  const token = 'sk-' + 'SyntheticSecret0123456789'.repeat(2);
  const content = JSON.stringify({ token, body: 'x'.repeat(500) });
  const required = { input: undefined, result: { content } };
  expect(describeCollapsedToolCall(required)).toBe('Object with 2 fields');
  const output = describeToolCallDetail(required).outputText;
  expect(output).toContain('[token removed]');
  expect(output).not.toContain(token);
  expect(output).toContain('x'.repeat(500));
});
