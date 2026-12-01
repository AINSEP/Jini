import type { ArtifactManifest } from '../core/index.js';

/** Generic artifact-file shape a host's project/workspace file maps onto. */
export interface ArtifactFile {
  name: string;
  kind: string;
  content?: string;
  url?: string;
  manifest?: ArtifactManifest;
}
