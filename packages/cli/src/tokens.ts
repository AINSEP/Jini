/**
 * `@jini-ai/core` DI token for this package's one composable service, per
 * extraction-plan §2.2 ("Kernel exports only kernel-service tokens... every
 * other token lives in its owning feature package") and following the
 * `XToken` naming precedent set by `packages/daemon/src/tokens.ts`. Hosts resolve
 * this token to get the concrete `CommandRegistry` for direct subcommand wiring.
 */
import { token } from '@jini-ai/core';
import type { CommandRegistry } from './command-registry.js';

export const CommandRegistryToken = token<CommandRegistry>({ id: 'jini.cli.commandRegistry' });
