/** Put the spec preference and site default ahead of other eligible providers in registry order. */
export function orderChartProviders<Entry extends { id: string }>(
  { candidates }: { candidates: readonly Entry[] },
  { provider, siteProvider }: { provider?: string | undefined; siteProvider?: string | undefined } = {},
): readonly Entry[] {
  const pinned = [provider, siteProvider].flatMap((id) => candidates.filter((entry) => entry.id === id));
  return [...new Set([...pinned, ...candidates])];
}
