import { orFallbackSync } from '@jini-ai/core/errors/idioms';

type FileReference = { readonly name: string; readonly url: string };

function safeDownloadPath(value: unknown): value is string {
  // A tool result can identify a file the host serves. The browser performs the authenticated
  // request only on click, using the host's normal access checks.
  return typeof value === 'string' && /^\/(?!\/)[^\\\u0000-\u0020\u007f]+$/u.test(value);
}

function fileReference(value: unknown, explicitList: boolean): FileReference | undefined {
  if (value === null || typeof value !== 'object') return undefined;
  const { name, url, path, libraryId, reference } = value as Record<string, unknown>;
  if (typeof name !== 'string' || name.trim().length === 0) return undefined;
  if (explicitList && safeDownloadPath(url)) return { name, url };
  // Saved exports already carry a Library identity and a path. A bare path can be a
  // filesystem path or navigation hint, so only use it with the existing export metadata.
  if (typeof libraryId === 'string' && typeof reference === 'string' && safeDownloadPath(path)) {
    return { name, url: path };
  }
  return undefined;
}

function fileReferences(text: string): FileReference[] {
  // Other JSON results still use the existing text renderer.
  if (!text.trimStart().startsWith('{')) return [];
  const value = orFallbackSync({ work: () => JSON.parse(text) as { files?: unknown }, fallback: null, step: 'Read tool result files' });
  if (Array.isArray(value?.files)) {
    return value.files.map((file: unknown) => fileReference(file, true)).filter((file) => file !== undefined);
  }
  const published = fileReference(value, false);
  return published ? [published] : [];
}

export function ToolResultFiles({ text, label }: { text: string; label: string }) {
  const files = fileReferences(text);
  if (files.length === 0) return null;
  return (
    <ul aria-label={label}>
      {files.map(({ name, url }, index) => (
        <li key={index}><a href={url} download={name}>{name}</a></li>
      ))}
    </ul>
  );
}
