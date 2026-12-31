/** The card builders as one object, pinned to the core port so a signature change breaks this build. */
import type { SurfaceCardsPort } from '@jini-ai/core';
import type { UIResource } from '@jini-ai/protocol/mcp-ui';
import { defineSecretCardTool } from './secret-card.js';
import { buildSignInCard, waitAtSignInCard } from './sign-in-card.js';
import { buildFormSurface } from './surfaces/form.js';
import { buildOutcomeSurface } from './surfaces/outcome.js';

import { ToolInputError, type ToolRegistration } from '@jini-ai/core';
import { isNonArrayRecord } from '@jini-ai/core/records';

export const mcpUiCards = {
  defineSecretCardTool, buildSignInCard, waitAtSignInCard, buildFormSurface, buildOutcomeSurface,
} satisfies SurfaceCardsPort<UIResource>;

export interface NoteCardPart {
  readonly kind: 'note';
  readonly title: string;
  readonly lines: readonly [string] | readonly [string, string];
  readonly link?: string;
  readonly suggestedReply?: string;
}

export interface NoteCardPort {
  show(required: { part: NoteCardPart; runId: string; executionId: string }): void | Promise<void>;
}

function short(value: unknown, max: number): string {
  if (typeof value !== 'string' || !value.trim() || value.length > max || /[\r\n]/.test(value)) {
    throw new ToolInputError({ message: `Use one nonempty line of at most ${max} characters.` });
  }
  return value.trim();
}

function noteAction(input: Record<string, unknown>): Pick<NoteCardPart, 'link' | 'suggestedReply'> {
  if (input.link === undefined) return input.suggestedReply === undefined ? {} : { suggestedReply: short(input.suggestedReply, 160) };
  const link = short(input.link, 2048);
  if (input.suggestedReply !== undefined || !/^https?:\/\//i.test(link) || !URL.canParse(link)) {
    throw new ToolInputError({ message: 'Give one web link or one suggested reply.' });
  }
  return { link };
}

function readNote(value: unknown): NoteCardPart {
  const candidate = { value };
  if (!isNonArrayRecord(candidate)) throw new ToolInputError({ message: 'Give a note title and lines.' });
  const input = candidate.value;
  if ( !Array.isArray(input.lines) || ![1, 2].includes(input.lines.length)) {
    throw new ToolInputError({ message: 'Give the note one or two short lines.' });
  }
  const first = short(input.lines[0], 160);
  const lines: NoteCardPart['lines'] = input.lines.length === 1 ? [first] : [first, short(input.lines[1], 160)];
  return { kind: 'note', title: short(input.title, 80), lines, ...noteAction(input) };
}

/** The outcome card draws its details above the message, so a suggested reply takes the message's place at the end. */
function noteText({ lines, suggestedReply }: NoteCardPart): { message: string; description?: string } {
  if (suggestedReply) return { description: lines.join(' '), message: `You could reply: “${suggestedReply}”` };
  return lines.length === 2 ? { description: lines[0], message: lines[1] } : { message: lines[0] };
}

/** Register with the host tool registry. Only the chat gets the rendered resource. */
export function createNoteCardTool({ port }: { port?: NoteCardPort } = {}): ToolRegistration {
  return {
    descriptor: {
      id: 'show_note', readOnly: true, sideEffects: 'none',
      purpose: 'Show a brief, display-only note for one important point the person might miss.',
      description: `Show a note with a title and one or two short lines in chat.
Use when: Use rarely, for one important point the person might miss.
Don't use when: A regular message is enough or a decision or secret is needed. Never ask for approval or credentials.
Arguments: Give a title (up to 80 characters) and lines (one or two strings of up to 160 characters each). Optionally give either an HTTP or HTTPS link (up to 2048 characters) or a suggestedReply (up to 160 characters). Use nonempty single-line strings.
Returns: shown is true after delivery.
Side effects: Emits the note to the chat surface and passes the structured note to the host when configured. A suggested reply is never sent automatically.
Fails when: Input is invalid, the request is already aborted, neither output is available or delivery fails.`,
      inputSchema: { type: 'object', additionalProperties: false, required: ['title', 'lines'], properties: {
        title: { type: 'string', maxLength: 80 },
        lines: { type: 'array', minItems: 1, maxItems: 2, items: { type: 'string', maxLength: 160 } },
        link: { type: 'string', maxLength: 2048 }, suggestedReply: { type: 'string', maxLength: 160 },
      } },
    },
    policy: { authorize: () => 'allow' },
    async handler({ input, executionId, run, signal }, { emitSurface } = {}) {
      signal.throwIfAborted();
      const part = readNote(input);
      if (!emitSurface && !port) throw new ToolInputError({ message: 'This chat cannot show a note.' });
      const surface = buildOutcomeSurface({
        uri: `ui://jini/note/${encodeURIComponent(executionId)}`, title: part.title, state: 'success',
        ...noteText(part),
        ...(part.link ? { openLinkUrl: part.link, openLinkLabel: 'Open link' } : {}),
      });
      const resource = { ...surface, resource: { ...surface.resource, _meta: { ...surface.resource._meta, note: part } } };
      await emitSurface?.({ channel: 'mcp-ui', payload: { resource } });
      await port?.show({ part, executionId, runId: run.id });
      return { shown: true };
    },
  };
}
