import { useMemo } from 'react';
import type { ArtifactViewProps } from './ArtifactView.js';

/** Resolve the artifact once per input change. */
export function useArtifactView({ file, registry, hints }: Pick<ArtifactViewProps, 'file' | 'registry' | 'hints'>, _options = {}) {
  const match = useMemo(() => registry.resolve({ file }, { hints }), [registry, file, hints]);
  return { match };
}
