import type { SurfaceEmitter } from '@jini-ai/core';
import { z } from 'zod';
import type { DeckExportFormat, SlideDeck } from './schema.js';

export interface WorkspaceContext {
  page: string;
  recordId?: string;
  recordSlug?: string;
}

export interface CommandCaller {
  actor: 'user' | 'agent';
  signal?: AbortSignal;
  chatScope?: {
    workspace?: WorkspaceContext;
    libraryChatId?: string;
    openPage?: (page: string) => void;
    renderDeck?: (request: { type: 'exportDeck'; deck: SlideDeck; format: DeckExportFormat; slideId?: string }, signal?: AbortSignal) => Promise<Uint8Array>;
  };
  tool?: { options?: { emitSurface?: SurfaceEmitter } };
}

export interface SlideTool<Input extends z.ZodType> {
  id: string;
  description: string;
  input: Input;
  output: z.ZodType;
  inputSchema?: object;
  outputSchema?: object;
  uiOnly?: boolean;
  risk: 'read' | 'local-reversible';
  guidanceCapabilities?: string[];
  example?: z.input<Input>;
  apply(input: z.output<Input>, caller: CommandCaller): unknown;
}

export interface SlideToolRegistry {
  register<Input extends z.ZodType>(tool: SlideTool<Input>): void;
}

export const command = <Input extends z.ZodType>(tool: SlideTool<Input>) => tool;
export const emptyInput = z.strictObject({});
export const nativeOutput = { output: z.unknown(), outputSchema: {}, uiOnly: true } as const;

export const officeExportFile = z.strictObject({
  libraryId: z.uuid(), name: z.string(), reference: z.string(), path: z.string(),
});

export type FileExporter = (file: { name: string; mime: string; bytes: Uint8Array },
  options: { chatId?: string; signal?: AbortSignal }) => Promise<z.output<typeof officeExportFile>>;
