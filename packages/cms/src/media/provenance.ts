import { canonicalJson } from '@jini-ai/core/records';
import { MediaValidationError, type MediaProvenance } from './types.js';

/** Keep only a relative origin label; reject absolute, encoded traversal and control characters.
 * @throws MediaValidationError before storage for unsafe paths. @complexity O(path length). */
function relativeOrigin({ path }: { path: string }, _options = {}): string {
  let decoded: string;
  try { decoded = decodeURIComponent(path).replace(/\\/g, '/'); }
  catch { throw new MediaValidationError({ message: 'source path must be a safe relative path' }); }
  const parts = decoded.split('/');
  if (/(?:^[~/])|:|[\x00-\x1f\x7f?#%]/.test(decoded) || parts.some(part => !part || part === '..' || part === '.')) {
    throw new MediaValidationError({ message: 'source path must be a safe relative path' });
  }
  return decoded;
}

/** A generator label (model or vendor id) is a short plain catalog id, never free text.
 * @throws MediaValidationError for blank, control-character or over-long labels. @complexity O(label length). */
function generatorLabel({ label }: { label: string }, _options = {}): string {
  if (label.trim() === '' || label.length > 200 || /[\x00-\x1f\x7f]/.test(label)) {
    throw new MediaValidationError({ message: 'generated image model and vendor must be short plain labels (1-200 characters, no line breaks)' });
  }
  return label;
}

/** Keep a generated origin's optional path, model and vendor; omit each field that is absent.
 * @throws MediaValidationError for an unsafe path or label. @complexity O(origin length). */
function generatedOrigin({ source }: { source: Extract<MediaProvenance, { kind: 'generated' }> }, _options = {}): MediaProvenance {
  return {
    kind: 'generated',
    ...(source.path === undefined ? {} : { path: relativeOrigin({ path: source.path }) }),
    ...(source.model === undefined ? {} : { model: generatorLabel({ label: source.model }) }),
    ...(source.provider === undefined ? {} : { provider: generatorLabel({ label: source.provider }) }),
  };
}

/** Capture bounded, public derivation settings and detach the lineage from caller state. */
function derivedOrigin({ source }: { source: Extract<MediaProvenance, { kind: 'derived' }> }): MediaProvenance {
  const operation = generatorLabel({ label: source.operation });
  // Bound fan-out and reject paths or non-catalog values in IDs.
  if (source.sourceIds.length > 128 || source.sourceIds.some(id => !/^[a-zA-Z0-9_-]{1,200}$/u.test(id))) {
    throw new MediaValidationError({ message: 'derived media source IDs must be stable asset identifiers' });
  }
  try {
    const params = canonicalJson({ value: source.params });
    // The record may be returned to an agent. Only persist public operation settings.
    if (new TextEncoder().encode(params).byteLength > 16 * 1024) throw new Error('metadata too large');
    return { kind: 'derived', operation, sourceIds: [...source.sourceIds], params: JSON.parse(params) };
  } catch {
    throw new MediaValidationError({ message: 'derived media settings must be bounded JSON' });
  }
}

/** Strip credentials, query and fragment from an HTTP(S) origin URL.
 * @throws MediaValidationError for an invalid URL or non-HTTP(S) protocol. */
function safeUrlOrigin({ source }: { source: Extract<MediaProvenance, { kind: 'url' }> }, _options = {}): MediaProvenance {
  let url: URL;
  // Read source.url inside the try: a host-provided accessor that throws must surface as MediaValidationError.
  try { url = new URL(source.url); }
  catch { throw new MediaValidationError({ message: 'source URL must be HTTP or HTTPS' }); }
  if (!['https:', 'http:'].includes(url.protocol)) throw new MediaValidationError({ message: 'source URL must be HTTP or HTTPS' });
  url.username = ''; url.password = ''; url.search = ''; url.hash = '';
  return { kind: 'url', url: url.href };
}

/** Project origin metadata through an allowlist, removing URL credentials, queries and fragments.
 * Call before any upload effects; never persist filesystem roots or signed URL credentials.
 * @throws MediaValidationError for an invalid URL, kind or path. @complexity O(origin length). */
export function safeMediaProvenance({ source }: { source?: MediaProvenance | undefined }, _options = {}): MediaProvenance {
  if (!source) return { kind: 'upload' };
  if (source.kind === 'url') return safeUrlOrigin({ source });
  if (source.kind === 'picked-folder') return { kind: source.kind, path: relativeOrigin({ path: source.path }) };
  if (source.kind === 'derived') return derivedOrigin({ source });
  if (source.kind === 'generated') return generatedOrigin({ source });
  if (source.kind === 'upload') {
    return source.path === undefined ? { kind: source.kind } : { kind: source.kind, path: relativeOrigin({ path: source.path }) };
  }
  throw new MediaValidationError({ message: 'unknown source kind' });
}
