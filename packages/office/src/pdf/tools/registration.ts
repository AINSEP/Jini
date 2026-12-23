import { defineTool, type ToolExecutionContext, type ToolRegistration } from '@jini-ai/core';
import { z } from 'zod';
import { runPdfCommand, type CommandCaller, type PdfCommandDefinition, type PdfToolRegistry } from './command.js';
import type { Inverse } from './output.js';

export interface PdfToolHost {
  register(registration: ToolRegistration): void;
  policy: ToolRegistration['policy'];
  translate?(context: ToolExecutionContext, key: string): string;
  chatScope?(context: ToolExecutionContext): CommandCaller['chatScope'];
  review?(context: ToolExecutionContext, copy: Parameters<NonNullable<Parameters<typeof runPdfCommand>[3]>>[0]): ReturnType<NonNullable<Parameters<typeof runPdfCommand>[3]>>;
  recordUndo?(context: ToolExecutionContext, inverse: Inverse): void;
}

/** Register agent-visible commands on the host's existing tool executor. */
export function bindPdfToolCommands(host: PdfToolHost): PdfToolRegistry {
  return {
    register(definition) {
      // The host's authenticated renderer transport owns native-only bridge calls.
      if (definition.uiOnly) return;
      host.register(registration(host, definition));
    },
  };
}

function registration<Input extends z.ZodType>(host: PdfToolHost, definition: PdfCommandDefinition<Input>): ToolRegistration {
  const inputSchema = definition.inputSchema ?? z.toJSONSchema(definition.input, { io: 'input' });
  const outputSchema = definition.outputSchema ?? z.toJSONSchema(definition.output);
  return {
    descriptor: defineTool({
      id: definition.id,
      description: definition.description,
      purpose: definition.description.split('\n', 1)[0]!,
      inputSchema,
      outputSchema,
      readOnly: definition.risk === 'read',
    }),
    policy: host.policy,
    async handler(context) {
      const chatScope = host.chatScope?.(context);
      const review = host.review && ((copy: Parameters<NonNullable<PdfToolHost['review']>>[1]) => host.review!(context, copy));
      const translate = host.translate && ((key: string) => host.translate!(context, key));
      const { output, inverse } = await runPdfCommand(definition, context.input,
        { actor: 'agent', signal: context.signal, translate, ...(chatScope && { chatScope }) }, review);
      if (inverse) host.recordUndo?.(context, inverse);
      return output;
    },
  };
}
