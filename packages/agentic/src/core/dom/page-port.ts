/**
 * @file A page-control port over a `PageDriver`: the capability ids the driver serves and one `execute`
 * that runs a page capability against it. The shape is structural so a chat package can accept it
 * (its `ChatPagePort`) without agentic importing chat.
 */
import { pageCapabilitiesForDriver } from '../page-capabilities.js';
import { executePageCapability } from '../page-executor.js';
import type { PageDriver } from '../page-driver.js';
import type { NavigationTools } from '../navigation-tools.js';
import { createDomPageDriver, type DomPageDriverOptions, type DomPageDriverRequired } from './dom-page-driver.js';

export interface DriverPagePort {
  readonly capabilityIds: readonly string[];
  execute(
    required: { capabilityId: string; input: Record<string, unknown> },
    optional?: { signal?: AbortSignal },
  ): Promise<unknown>;
}

/**
 * Binds a page driver as a port: the ids come from the shared page capability list and execution goes
 * through the shared executor, so every host serves the same verbs.
 * Hosts with a navigation port can advertise its additional exact IDs on the same surface.
 * @complexity O(1) to build; `execute` is one executor call.
 */
export function createDriverPagePort(
  { driver }: { driver: PageDriver },
  { navigation }: { navigation?: NavigationTools | undefined } = {},
): DriverPagePort {
  return {
    capabilityIds: [...pageCapabilitiesForDriver({ driver }).map(({ id }) => id), ...(navigation?.capabilityIds ?? [])],
    execute: (args, optional) => navigation?.capabilityIds.includes(args.capabilityId)
      ? navigation.execute(args, optional)
      : executePageCapability({ driver, ...args }, optional),
  };
}

/** Bind the real DOM in a trusted desktop renderer, keeping handle and field guards in-process. */
export function createRendererPagePort(
  required: DomPageDriverRequired,
  { driver, navigation }: { driver?: DomPageDriverOptions | undefined; navigation?: NavigationTools | undefined } = {},
): DriverPagePort {
  return createDriverPagePort({ driver: createDomPageDriver(required, driver) }, { navigation });
}
