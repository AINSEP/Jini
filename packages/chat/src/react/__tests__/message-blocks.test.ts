import { describe, expect, it } from 'vitest';
import { assistantContentFromEvents } from '../../core/index.js';
import { interleaveMessageBlocks } from '../message-blocks.js';
import type { AgentEvent } from "@jini-ai/core/contracts/site/chat-core";

/**
 * @file Ordering is the visible feature; the refusal paths are the safety net, so they get the
 * heavier coverage. A wrong `null` costs the interleaved layout. A wrong reconstruction silently
 * drops or duplicates the assistant's actual words.
 */

interface Row {
  id: string;
}

const text = (t: string): AgentEvent => ({ kind: 'text', text: t });
const toolUse = (id: string, name = 'tool'): AgentEvent => ({ kind: 'tool_use', id, name, input: {} });
const toolResult = (toolUseId: string): AgentEvent => ({ kind: 'tool_result', toolUseId, content: 'ok', isError: false });
const ext = (name: string, data: unknown = {}): AgentEvent => ({ kind: 'ext', name, data });

/** `content` as `useConversation` builds it: every text event concatenated, nothing else. */
function contentOf(events: readonly AgentEvent[]): string {
  return events.reduce((acc, ev) => (ev.kind === 'text' ? acc + ev.text : acc), '');
}

describe('interleaveMessageBlocks', () => {
  it('keeps legacy saved step text in separate paragraphs without splitting deltas within a step', () => {
    const events: AgentEvent[] = [text('Retry.'), { kind: 'usage', outputTokens: 10 }, text('I ne'), text('ed context.')];
    for (const content of ['Retry.I need context.', 'Retry.\n\nI need context.']) {
      expect(interleaveMessageBlocks({ events, content, rows: [] })?.filter(block => block.kind === 'text').map(block => block.text))
        .toEqual(['Retry.', 'I need context.']);
    }
  });

  it('places tool cards where they occurred, splitting the text around them', () => {
    const events = [text('Looking for a tool. '), toolUse('t1'), toolResult('t1'), text('Done — it is English now.')];
    const rows: Row[] = [{ id: 't1' }];

    const blocks = interleaveMessageBlocks({ events, content: contentOf(events), rows });

    expect(blocks).not.toBeNull();
    expect(blocks!.map((b) => b.kind)).toEqual(['text', 'tools', 'text']);
    expect(blocks![0]).toMatchObject({ kind: 'text', text: 'Looking for a tool. ' });
    expect(blocks![2]).toMatchObject({ kind: 'text', text: 'Done — it is English now.' });
  });

  it('accepts content saved with a paragraph break between steps (assistantContentFromEvents), not only the old glued shape', () => {
    const events = [text('Need project id.'), toolUse('t1'), toolResult('t1'), text('Done.')];
    const blocks = interleaveMessageBlocks({ events, content: 'Need project id.\n\nDone.', rows: [{ id: 't1' }] });
    expect(blocks?.map((b) => b.kind)).toEqual(['text', 'tools', 'text']);
    expect(blocks?.[0]).toMatchObject({ kind: 'text', text: 'Need project id.' });
    expect(blocks?.[2]).toMatchObject({ kind: 'text', text: 'Done.' });
  });

  it('finishes a sentence before the tool card that interrupted it, and leaves later paragraphs after the card', () => {
    const events = [text('The page lists'), toolUse('t1'), toolResult('t1'), text('three '), text('plans.\n\nPick one.')];
    const blocks = interleaveMessageBlocks({ events, content: assistantContentFromEvents({ events }), rows: [{ id: 't1' }] })!;
    expect(blocks.map((b) => (b.kind === 'text' ? b.text : b.kind))).toEqual(['The page lists three plans.', 'tools', '\n\nPick one.']);
  });

  it('still lays out a row saved with a break in the middle of a sentence', () => {
    const events = [text('The page lists'), toolUse('t1'), text('three plans.')];
    const blocks = interleaveMessageBlocks({ events, content: 'The page lists\n\nthree plans.', rows: [{ id: 't1' }] });
    expect(blocks?.map((b) => b.kind)).toEqual(['text', 'tools', 'text']);
  });

  it('coalesces consecutive tool calls into ONE group so a run of calls stays one visual block', () => {
    const events = [
      text('Working.'),
      toolUse('t1'),
      toolResult('t1'),
      toolUse('t2'),
      toolResult('t2'),
      toolUse('t3'),
      toolResult('t3'),
      text('Finished.'),
    ];
    const rows: Row[] = [{ id: 't1' }, { id: 't2' }, { id: 't3' }];

    const blocks = interleaveMessageBlocks({ events, content: contentOf(events), rows })!;

    expect(blocks.map((b) => b.kind)).toEqual(['text', 'tools', 'text']);
    const tools = blocks[1] as { kind: 'tools'; rows: readonly Row[] };
    expect(tools.rows.map((r) => r.id)).toEqual(['t1', 't2', 't3']);
  });

  it('separates tool groups that have text between them', () => {
    const events = [toolUse('t1'), toolResult('t1'), text('Interim thought.'), toolUse('t2'), toolResult('t2')];
    const rows: Row[] = [{ id: 't1' }, { id: 't2' }];

    const blocks = interleaveMessageBlocks({ events, content: contentOf(events), rows })!;

    expect(blocks.map((b) => b.kind)).toEqual(['tools', 'text', 'tools']);
  });

  it('handles a message that opens with a tool call and has no leading text', () => {
    const events = [toolUse('t1'), toolResult('t1'), text('Result explained.')];
    const blocks = interleaveMessageBlocks({ events, content: contentOf(events), rows: [{ id: 't1' }] })!;

    expect(blocks.map((b) => b.kind)).toEqual(['tools', 'text']);
  });

  it('preserves every character of the original content across the split', () => {
    const events = [text('alpha '), toolUse('t1'), text('beta '), toolUse('t2'), text('gamma')];
    const content = contentOf(events);

    const blocks = interleaveMessageBlocks({ events, content, rows: [{ id: 't1' }, { id: 't2' }] })!;
    const rejoined = blocks
      .filter((b): b is { kind: 'text'; text: string; key: string } => b.kind === 'text')
      .map((b) => b.text)
      .join('');

    expect(rejoined).toBe(content);
  });

  // --- refusal paths ---------------------------------------------------------

  it('refuses when the text events do not reproduce content byte for byte', () => {
    const events = [text('from events'), toolUse('t1')];
    // A message whose content was assembled some other way, or persisted before events existed.
    expect(interleaveMessageBlocks({ events, content: 'a completely different stored content', rows: [{ id: 't1' }] })).toBeNull();
  });

  it('refuses on a whitespace-only difference rather than accepting a close-enough match', () => {
    const events = [text('hello '), toolUse('t1')];
    expect(interleaveMessageBlocks({ events, content: 'hello', rows: [{ id: 't1' }] })).toBeNull();
  });

  it('refuses when a row never gets placed, rather than rendering a message missing its card', () => {
    // `t2` is in the timeline but has no `tool_use` in the event stream.
    const events = [text('hi'), toolUse('t1'), toolResult('t1')];
    expect(interleaveMessageBlocks({ events, content: contentOf(events), rows: [{ id: 't1' }, { id: 't2' }] })).toBeNull();
  });

  it('skips a tool_use the timeline deduped away, and still succeeds when all rows are placed', () => {
    // `t1` appears twice on the wire; `useToolTimeline` dedupes to one row.
    const events = [text('a'), toolUse('t1'), toolUse('t1'), text('b')];
    const blocks = interleaveMessageBlocks({ events, content: contentOf(events), rows: [{ id: 't1' }] })!;

    expect(blocks.map((b) => b.kind)).toEqual(['text', 'tools', 'text']);
    expect((blocks[1] as { rows: readonly Row[] }).rows).toHaveLength(1);
  });

  it('returns null when there is nothing to interleave, so the caller keeps its flat path', () => {
    expect(interleaveMessageBlocks({ events: undefined, content: 'text', rows: [{ id: 't1' }] })).toBeNull();
    expect(interleaveMessageBlocks({ events: [], content: '', rows: [{ id: 't1' }] })).toBeNull();
    expect(interleaveMessageBlocks({ events: [text('just prose')], content: 'just prose', rows: [] })).toBeNull();
  });

  // --- ext (MCP-UI / A2UI) surfaces ------------------------------------------

  it('places an ext surface where it occurred, with later text landing after it in its own block', () => {
    const events = [text('Opening the form. '), toolUse('t1'), ext('mcp-ui', { uri: 'ui://x' }), text('You picked: pro.')];
    const rows: Row[] = [{ id: 't1' }];

    const blocks = interleaveMessageBlocks({ events, content: contentOf(events), rows })!;

    expect(blocks.map((b) => b.kind)).toEqual(['text', 'tools', 'ext', 'text']);
    expect(blocks[2]).toMatchObject({ kind: 'ext', name: 'mcp-ui' });
    expect(blocks[3]).toMatchObject({ kind: 'text', text: 'You picked: pro.' });
  });

  it('regression: narration answering a submitted MCP-UI form lands AFTER the form, not before it', () => {
    // The exact live shape: tool_use opens the form, its `ext` event carries the rendered surface,
    // `tool_result` resolves once the human submits, and the model's narration only exists BECAUSE
    // of that submission — it must render below the card, not above it.
    const events = [
      text("I'll open the form."),
      toolUse('demo', 'assistant_demo_choices'),
      ext('mcp-ui', { uri: 'ui://consumer/demo-choices' }),
      toolResult('demo'),
      text('You picked: Pro + Analytics.'),
    ];
    const rows: Row[] = [{ id: 'demo' }];

    const blocks = interleaveMessageBlocks({ events, content: contentOf(events), rows })!;

    expect(blocks.map((b) => b.kind)).toEqual(['text', 'tools', 'ext', 'text']);
    expect(blocks[3]).toMatchObject({ text: 'You picked: Pro + Analytics.' });
  });

  it('folds every ext event sharing a name into ONE block at its first occurrence', () => {
    // Mirrors A2UI's own createSurface -> updateComponents -> ... sequence: later events for the
    // same name must not create a second block or split the surrounding text.
    const events = [ext('a2ui'), text('working'), ext('a2ui'), text(' more'), ext('a2ui')];

    const blocks = interleaveMessageBlocks({ events, content: contentOf(events), rows: [] })!;

    expect(blocks.map((b) => b.kind)).toEqual(['ext', 'text']);
    expect(blocks[1]).toMatchObject({ text: 'working more' });
  });

  it('does not refuse purely for having no tool rows, when an ext event exists to interleave', () => {
    const events = [text('a'), ext('mcp-ui'), text('b')];

    expect(interleaveMessageBlocks({ events, content: contentOf(events), rows: [] })).not.toBeNull();
  });

  // host stuck-chat investigation, 2026-09-27: a run showed a Supabase connect card, answered one
  // choice card, then asked a second. Every `mcp-ui` event shared ONE slot at the first card's
  // position, so the second card rendered far above the spinning tool row the human was looking at
  // and the run waited on a card nobody could see.
  it('gives each keyed surface its own slot at its own first occurrence, so a later card renders where it arrived', () => {
    const surface = (uri: string) => ext('mcp-ui', { uri });
    const events = [
      toolUse('t1'),
      surface('ui://connect'),
      toolResult('t1'),
      text('Connected. '),
      toolUse('t2'),
      surface('ui://choice-1'),
      toolResult('t2'),
      surface('ui://connect'),
      text('Making one.'),
      toolUse('t3'),
      surface('ui://choice-2'),
    ];
    const rows: Row[] = [{ id: 't1' }, { id: 't2' }, { id: 't3' }];
    const slotOf = (ev: { name: string; data: unknown }) => `${ev.name}:${(ev.data as { uri: string }).uri}`;

    const blocks = interleaveMessageBlocks({ events, content: contentOf(events), rows }, { slotOf: slotOf })!;

    expect(blocks.map((b) => (b.kind === 'ext' ? `ext ${b.slot}` : b.kind))).toEqual([
      'tools',
      'ext mcp-ui:ui://connect',
      'text',
      'tools',
      'ext mcp-ui:ui://choice-1',
      'text',
      'tools',
      'ext mcp-ui:ui://choice-2',
    ]);
  });

  it('keeps one slot per name when no slot key is given', () => {
    const events = [ext('mcp-ui', { uri: 'a' }), text('x'), ext('mcp-ui', { uri: 'b' })];

    const blocks = interleaveMessageBlocks({ events, content: contentOf(events), rows: [] })!;

    expect(blocks.map((b) => (b.kind === 'ext' ? `ext ${b.slot}` : b.kind))).toEqual(['ext mcp-ui', 'text']);
  });

  it('marks where each reply ends at every mid-run user message, even when their ext slots fold into one', () => {
    const events = [text('first'), ext('user_message', { id: 'm1' }), text('second'), ext('user_message', { id: 'm2' }), text('third')];
    const blocks = interleaveMessageBlocks({ events, content: contentOf(events), rows: [] })!;
    expect(blocks.map((b) => b.kind)).toEqual(['text', 'reply-end', 'ext', 'text', 'reply-end', 'text']);
    expect(blocks.filter((b) => b.kind === 'reply-end')).toMatchObject([{ index: 0 }, { index: 1 }]);
  });

  it('ignores non-text, non-tool events when reconstructing', () => {
    const events: AgentEvent[] = [
      { kind: 'status', label: 'starting' },
      text('a'),
      { kind: 'thinking', text: 'hmm' },
      toolUse('t1'),
      { kind: 'usage', inputTokens: 1, outputTokens: 2 },
      text('b'),
    ];

    const blocks = interleaveMessageBlocks({ events, content: 'ab', rows: [{ id: 't1' }] })!;

    expect(blocks.map((b) => b.kind)).toEqual(['text', 'tools', 'text']);
    expect(blocks[0]).toMatchObject({ text: 'a' });
    expect(blocks[2]).toMatchObject({ text: 'b' });
  });
  it('returns null for undefined or empty events even when rows exist', () => {
    expect(interleaveMessageBlocks({ events: undefined, content: '', rows: [{ id: 't1' }] })).toBeNull();
    expect(interleaveMessageBlocks({ events: [], content: '', rows: [{ id: 't1' }] })).toBeNull();
  });

  it('skips a repeated tool_use id after its row was placed, keeping the later text in its own block', () => {
    const events = [toolUse('t1'), text('x'), toolUse('t1'), text('y')];
    const blocks = interleaveMessageBlocks({ events, content: contentOf(events), rows: [{ id: 't1' }] })!;
    expect(blocks).toEqual([
      { kind: 'tools', rows: [{ id: 't1' }], key: 'tools-0' },
      { kind: 'text', text: 'xy', key: 'text-1' },
    ]);
  });

  it('keys every block by its position at creation, and a coalesced group keeps its first key', () => {
    const events = [text('a'), toolUse('t1'), toolUse('t2'), ext('form'), ext('user_message'), text('b')];
    const blocks = interleaveMessageBlocks({ events, content: contentOf(events), rows: [{ id: 't1' }, { id: 't2' }] })!;
    expect(blocks).toEqual([
      { kind: 'text', text: 'a', key: 'text-0' },
      { kind: 'tools', rows: [{ id: 't1' }, { id: 't2' }], key: 'tools-1' },
      { kind: 'ext', name: 'form', slot: 'form', key: 'ext-form' },
      { kind: 'reply-end', index: 0, key: 'reply-end-0' },
      { kind: 'ext', name: 'user_message', slot: 'user_message', key: 'ext-user_message' },
      { kind: 'text', text: 'b', key: 'text-5' },
    ]);
  });

  it('flushes pending text before a reply-end even when that boundary slot was already emitted', () => {
    const events = [ext('user_message'), text('a'), ext('user_message'), toolUse('t1')];
    const blocks = interleaveMessageBlocks({ events, content: contentOf(events), rows: [{ id: 't1' }] })!;
    expect(blocks.map((b) => b.key)).toEqual(['reply-end-0', 'ext-user_message', 'text-2', 'reply-end-1', 'tools-4']);
  });
});
