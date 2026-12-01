import { ok, type RouteInputContext } from "@jini-ai/core/contracts/server";
import { rejectRoute } from "@jini-ai/core/errors/route-refusal";

/** Preserve each host's missing-session diagnosis before any ceremony work. */
export function ceremonyPrincipal<T extends { id: string }>({ context, deps }: {
  context: T | undefined; deps: { missingPrincipalMessage: string };
}, _optional: Record<string, never> = {}): T {
  if (!context) throw new Error(deps.missingPrincipalMessage);
  return context;
}

/** Parsing stays total; execute validates fields only after its authorization pre-check. */
export const parseCeremonyBody = (raw: RouteInputContext) => ok({ value: raw.body });

/** Preserve nullish-only conversion: field checks, rather than parsing, reject invalid bodies. */
export const ceremonyFields = ({ input }: { input: RouteInputContext["body"] }): Record<string, unknown> => (input ?? {}) as Record<string, unknown>;

/** Pre-check instance access before a lock or body validation; the gateway still rechecks access. */
export async function preAuthorizeCeremony({ authorize, principalId, permission, code }: {
  authorize: (required: { principalId: string; permission: string }) => Promise<{ allowed: boolean; reason: string }>;
  principalId: string; permission: string; code: string;
}, _optional: Record<string, never> = {}): Promise<void> {
  const { allowed, reason } = await authorize({ principalId, permission });
  if (allowed) return;
  rejectRoute({
    status: 403,
    error: `principal '${principalId}' is not authorized for '${permission}' (${reason})`,
    code,
    details: { permission, reason },
  });
}
