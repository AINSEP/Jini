import { redactStandaloneCardNumbers } from '@jini-ai/core/redaction';

/**
 * A tool result's content as its `tool_result` event carries it: payment cards masked in its text,
 * record ids left readable. The model's copy is built from the original.
 */
export function recordedToolContent<Content extends string | readonly object[]>({ content }: { content: Content }): Content {
  if (typeof content === 'string') return redactStandaloneCardNumbers({ input: content }) as Content;
  return content.map((part) => ('text' in part && typeof part.text === 'string'
    ? { ...part, text: redactStandaloneCardNumbers({ input: part.text }) }
    : part)) as unknown as Content;
}
