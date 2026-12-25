/** @file Not a public entry: this package's launch forms share the rule, hosts read `planRun`. */
import type { NativeToolPolicyInput } from '@jini-ai/core/contracts/agents';

/** The owner's Full CLI grant: the one rule under which a CLI may approve its own tool calls.
 * Every launch form of a CLI asks here, so one form can't allow what another refuses. O(1), pure.
 * @example hasCliParity({ cliParity: true, permissionMode: 'bypass' }); // true
 */
export function hasCliParity(policy: {
  cliParity?: boolean | undefined;
  permissionMode?: NativeToolPolicyInput['permissionMode'] | undefined;
  nativeToolAccess?: boolean | undefined;
}, _options: Record<string, never> = {}): boolean {
  return policy.cliParity === true && policy.permissionMode === 'bypass' && policy.nativeToolAccess !== false;
}
