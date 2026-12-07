import { useMemo, type ReactNode } from 'react';
import type { ArtifactViewProps, ArtifactViewSlots } from './ArtifactView.js';

/** Resolve the artifact once per input change and apply an optional annotation overlay. */
// The host now chooses the overlay through the renderer-agnostic wrapContent slot.
export function useArtifactView(
  { file, registry, hints, wrapContent }: Pick<ArtifactViewProps, 'file' | 'registry' | 'hints'> & Pick<ArtifactViewSlots, 'wrapContent'>,
): { match: ReturnType<ArtifactViewProps['registry']['resolve']>; wrap: (node: ReactNode) => ReactNode } {
  const match = useMemo(() => registry.resolve({ file }, { hints }), [registry, file, hints]);
  const wrap = (node: ReactNode): ReactNode => wrapContent ? wrapContent(node) : node;
  return { match, wrap };
}
