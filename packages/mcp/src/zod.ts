import { z } from 'zod/v4';
import { commandInputIssue, commandValueAt } from '@jini-ai/core';
import { createCommandSurfaceWithSchema } from './server/command-surface.js';
import { isStructuralCommand } from './server/command-surface-snapshot.js';
import type {
  CommandDefinition, CommandDispatch as RawCommandDispatch, CommandInputParser, CommandSurfaceHost as RawCommandSurfaceHost,
  SurfaceCommand,
} from './server/command-surface-types.js';

export { defineCommand } from './server/command-surface-types.js';
export type { CommandDefinition, UnavailableTool } from './server/command-surface-types.js';

type ZodSchema = z.core.$ZodType;
type PublishedInput = Record<string, unknown>;
type ParsedInput<C> = C extends CommandDefinition<infer Schema> ? Schema extends ZodSchema ? z.output<Schema> : PublishedInput : PublishedInput;
type Revision = string | number;

type Source<C> = readonly C[] | (() => { readonly revision: Revision; readonly commands: readonly C[] }) | {
  readonly revision?: Revision | (() => Revision);
  readonly list: (required: Record<string, never>) => readonly C[];
};

/** The command variant and its parsed output narrow together on the command's literal tool ID. */
export type CommandDispatch<Ctx, C extends SurfaceCommand = SurfaceCommand> = C extends SurfaceCommand
  ? Omit<RawCommandDispatch<Ctx>, 'toolId' | 'command' | 'input'> & {
    readonly toolId: C['id'];
    readonly command: C;
    readonly input: ParsedInput<C>;
  } : never;

export type CommandSurfaceHost<Ctx = undefined, C extends SurfaceCommand = SurfaceCommand> =
  Omit<RawCommandSurfaceHost<Ctx>, 'commands' | 'dispatch'> & {
    readonly commands: Source<C>;
    readonly dispatch: (call: CommandDispatch<Ctx, C>, context: Ctx) => unknown | Promise<unknown>;
  };

function isZodSchema(input: unknown): input is ZodSchema {
  return typeof input === 'object' && input !== null && '_zod' in input;
}

function toInputSchema(input: unknown): unknown {
  return isZodSchema(input) ? z.toJSONSchema(input, { io: 'input' }) : input;
}

function fieldIssues(issue: z.core.$ZodIssue, input: PublishedInput, schema: unknown) {
  // Custom messages can interpolate private values. Publish paths and schema fragments only.
  const path = issue.path.map(part => typeof part === 'number' ? part : String(part));
  if (issue.code === 'unrecognized_keys') {
    return issue.keys.map(key => commandInputIssue({ path: [...path, key], kind: 'unknown', schema }));
  }
  if (issue.code !== 'invalid_type') return [commandInputIssue({ path, kind: 'invalid', schema })];
  const kind = commandValueAt({ value: input, path }) === undefined ? 'missing' : 'wrong_type';
  return [{ ...commandInputIssue({ path, kind, schema }), expectedType: issue.expected }];
}

const parseInput: CommandInputParser = async ({ command, input, inputSchema }) => {
  if (!isStructuralCommand(command) || !isZodSchema(command.input)) return { ok: true, input };
  const result = await z.safeParseAsync(command.input, input);
  if (result.success) return { ok: true, input: result.data };
  return { ok: false, issues: result.error.issues.flatMap(issue => fieldIssues(issue, input, inputSchema)) };
};

/** Bind Zod command inputs once per registry revision. The package's main entry never imports Zod.
 * Before dispatch, parse with the original schema so the host gets its typed output. */
export function createCommandSurface<Ctx = undefined, const C extends SurfaceCommand = SurfaceCommand>(host: CommandSurfaceHost<Ctx, C>) {
  return createCommandSurfaceWithSchema<Ctx>({
    ...host,
    // The parser determines the output type from the same command object that accompanies dispatch.
    dispatch: (call, context) => host.dispatch(call as CommandDispatch<Ctx, C>, context),
  }, toInputSchema, parseInput);
}
