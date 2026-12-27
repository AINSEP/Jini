import type { AdminKit } from '../react/kit.js';
import type { AdminKitIssue } from '../react/kit-validation.js';
import { validateScreenKit } from '../react/kit-validation.js';
import { screenKitRequirements } from './screen-kit-manifest.js';

type ScreenSections = {
  [K in keyof AdminKit]?: readonly (keyof NonNullable<AdminKit[K]> & string)[];
};
const requirements = screenKitRequirements satisfies Readonly<Record<string, ScreenSections>>;

type Screen = keyof typeof requirements;
type Section<S extends Screen> = keyof (typeof requirements)[S] & keyof AdminKit;
type Entry<S extends Screen, K extends Section<S>> =
  (typeof requirements)[S][K] extends readonly (infer Name)[] ? Name : never;

/** The bindings a host must provide for a screen and its built-in collaborators. */
export type AdminScreenKit<S extends Screen> = S extends Screen ? {
  [K in Section<S>]: Pick<AdminKit[K], Entry<S, K> & keyof AdminKit[K]>;
} : never;

export function validateAdminScreenKit(screen: Screen, input: unknown): readonly AdminKitIssue[] {
  // JavaScript hosts can pass identifiers outside the TypeScript screen union.
  if (!Object.hasOwn(requirements, screen)) throw new Error(`Unknown admin screen: ${screen}`);
  return validateScreenKit(input, requirements[screen]);
}
