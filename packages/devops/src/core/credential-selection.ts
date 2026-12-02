/** Shared selection semantics for deployment and source-control credentials; no panel policy. */
/**
 * Every saved credential for one provider, in the order the server returned them.
 * @complexity O(n) in this workspace's total saved-credential count (small — see
 *   `VendorCredentialSetRepoPort.listByWorkspace`'s own doc for why no cap is needed).
 */
export function credentialsForProvider<Credential extends { providerId: string }>(
  { credentials, providerId }: { credentials: readonly Credential[]; providerId: string }, _optional: Record<string, never> = {},
): Credential[] {
  return credentials.filter((credential) => credential.providerId === providerId);
}

/**
 * Which saved connection (if any) a provider's flat credential row should treat as "connected" — the
 * group's DEFAULT row, which is also the exact row `resolveDefaultForPublish`/
 * `composePublishCredentialSource` (server-side `static-publish/credentials.ts`) actually publishes
 * with, so the row's own status can never claim "connected" for a saved credential a real publish
 * would not use. Falls back to the first saved row only as a defensive read for data saved before
 * this UI existed — the store's own write-path invariant (`decideCreateDefault`) guarantees at most
 * one row is ever marked default once any exist for a provider, so this fallback is unreachable
 * against data this UI itself ever wrote.
 * @complexity O(n) in this provider's own (small) saved-connection count.
 */
export function defaultCredentialForProvider<Credential extends { providerId: string; isDefault: boolean }>(
  { credentials, providerId }: { credentials: readonly Credential[]; providerId: string }, _optional: Record<string, never> = {},
): Credential | undefined {
  const forProvider = credentialsForProvider({ credentials, providerId });
  return forProvider.find((credential) => credential.isDefault) ?? forProvider[0];
}

