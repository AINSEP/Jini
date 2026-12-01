import { KIT_CONTRACT, implementedComponents, kitSpec, type ImplementedComponentName } from '../kit-contract.js';
import { assertKitContract, KitConfigError } from '../needs.js';
import { nativeKit } from './native/index.js';
import type { GuardMode, ReactKit, ResolvedKit } from './types.js';
type KitOptions = { id?: string; contract?: string; guard?: GuardMode };
export function createKit(required: { components?: Partial<ReactKit> }, optional: KitOptions = {}): ResolvedKit {
  const contract = optional.contract ?? KIT_CONTRACT.version;
  assertKitContract({ contract });
  const overrides = implementedComponents.filter(name => required.components?.[name] !== undefined);
  const issues = overrides.filter(name => {
    // Runtime callers can bypass TypeScript; validate unknown rather than assuming ComponentType's callable shape.
    const component: unknown = required.components![name];
    if (typeof component === 'function') return false;
    if (typeof component !== 'object' || component === null || !('$$typeof' in component)) return true;
    return ![Symbol.for('react.forward_ref'), Symbol.for('react.memo'), Symbol.for('react.lazy')].includes(component.$$typeof as symbol);
  });
  if (issues.length) throw new KitConfigError({ issues: issues.map(name => `${name} is not a component`) });
  const components = { ...nativeKit };
  // Ignore explicit undefined rather than erasing a working native default.
  for (const name of overrides) Object.assign(components, { [name]: required.components![name] });
  return Object.freeze({ id: optional.id ?? 'native', contract, components: Object.freeze(components),
    overrides: Object.freeze(overrides), violations: [], failed: new Set<ImplementedComponentName>(), guard: optional.guard ?? 'fallback' });
}
export function describeKit(required: { kit: ResolvedKit }, _optional: Record<string, never> = {}) {
  const { kit } = required;
  const coverage = implementedComponents.map(name => {
    let source: 'native-guard' | 'override' | 'native' = 'native';
    if (kit.overrides.includes(name)) source = 'override';
    if (kit.failed.has(name)) source = 'native-guard';
    return { component: name, parts: kitSpec[name].parts, source };
  });
  return { id: kit.id, contract: kit.contract, coverage,
    fallbacks: coverage.filter(entry => entry.source !== 'override').map(entry => entry.component),
    violations: kit.violations.map(violation => ({ ...violation, reasons: [...violation.reasons] })) };
}
