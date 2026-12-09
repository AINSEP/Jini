import { z } from 'zod';
import { createCommandSurfaceWithSchema } from './server/command-surface.js';
import type { CommandSurfaceHost } from './server/command-surface-types.js';

export { defineCommand } from './server/command-surface-types.js';
export type { CommandDefinition, CommandSurfaceHost, CommandDispatch, CommandAdmission } from './server/command-surface-types.js';

function toInputSchema(input: unknown): unknown {
  if (typeof input !== 'object' || input === null || !('_zod' in input)) return input;
  return z.toJSONSchema(input as z.ZodType, { io: 'input' });
}

/** Bind Zod command inputs once per registry revision. The package's main entry never imports Zod. */
export function createCommandSurface<Ctx = undefined>(host: CommandSurfaceHost<Ctx>) {
  return createCommandSurfaceWithSchema(host, toInputSchema);
}
