/**
 * @file A page-control port over a `PageDriver`: the capability ids the driver serves and one `execute`
 * that runs a page capability against it. The shape is structural so a chat package can accept it
 * (its `ChatPagePort`) without agentic importing chat.
 */
import type { PageScreenshotPorts } from '@jini-ai/core/contracts/site/agentic-dom';
import { pageCapabilitiesForDriver } from '../page-capabilities.js';
import { executePageCapability } from '../page-executor.js';
import type { PageDriver } from '../page-driver.js';
import type { NavigationTools } from '../navigation-tools.js';
import type { RouteNavigationTools } from '../route-navigation-tools.js';
import { createDomPageDriver, type DomPageDriverOptions, type DomPageDriverRequired } from './dom-page-driver.js';

interface PagePortOptions extends PageScreenshotPorts {
  navigation?: NavigationTools | undefined;
  routeNavigation?: RouteNavigationTools | undefined;
}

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
  { navigation, routeNavigation, ...capture }: PagePortOptions = {},
): DriverPagePort {
  return {
    capabilityIds: [
      ...pageCapabilitiesForDriver({ driver }, capture).map(({ id }) => id),
      ...(navigation?.capabilityIds ?? []),
      ...(routeNavigation?.capabilityIds ?? []),
    ],
    execute: (args, optional) => {
      if (navigation?.capabilityIds.includes(args.capabilityId)) return navigation.execute(args, optional);
      if (routeNavigation?.capabilityIds.includes(args.capabilityId)) return routeNavigation.execute(args, optional);
      return executePageCapability({ driver, ...args }, args.capabilityId === 'page.screenshot' ? { ...optional, ...capture } : optional);
    },
  };
}

/** Bind the real DOM in a trusted desktop renderer, keeping handle and field guards in-process. */
export function createRendererPagePort(
  required: DomPageDriverRequired,
  { driver, ...options }: PagePortOptions & { driver?: DomPageDriverOptions | undefined } = {},
): DriverPagePort {
  const port = createDomPageDriver(required, driver);
  // A visitor manifest opts in individual controls, not all the pixels around them.
  return createDriverPagePort({ driver: port }, driver?.publication
    ? { navigation: options.navigation, routeNavigation: options.routeNavigation }
    : options);
}
