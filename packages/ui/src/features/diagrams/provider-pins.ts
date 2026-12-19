export interface DiagramProviderPins {
  readonly provider?: string | undefined;
  readonly siteProvider?: string | undefined;
}

/** The explicit provider pin wins, then the site default, then registration order. */
export function orderDiagramProviders<T extends { readonly id: string }>(
  admitted: readonly T[], { provider, siteProvider }: DiagramProviderPins,
): readonly T[] {
  const explicit = admitted.find(({ id }) => id === provider);
  const site = admitted.find(({ id }) => id === siteProvider);
  const ordered = new Set<T>();
  // Pins name admitted entries only, and a shared pin occupies one slot.
  if (explicit) ordered.add(explicit);
  if (site) ordered.add(site);
  for (const entry of admitted) ordered.add(entry);
  return [...ordered];
}
