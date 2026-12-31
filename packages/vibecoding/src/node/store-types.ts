export interface ManifestFile { readonly path: string; readonly hash: string; readonly size: number }
export interface Manifest { readonly version: 1; readonly files: readonly ManifestFile[] }
export interface Fingerprint { readonly size: number; readonly mtimeMs: number; readonly ctimeMs: number }
export interface Current {
  readonly version: 1;
  readonly root: string;
  readonly revision: string;
  readonly generation: number;
  /** Previously selected revisions, newest first. Legacy v1 pointers omit this field. */
  readonly priorRevisions?: readonly string[];
  readonly revisionPins?: Readonly<Record<string, string>> | undefined;
  readonly pending: { readonly from: string | null } | null;
  readonly observed: Readonly<Record<string, Fingerprint>>;
}
