import { orFallbackSync } from '@jini-ai/core/errors/idioms';

type FileReference = { readonly name: string; readonly url: string };

function isFileReference(value: unknown): value is FileReference {
  if (value === null || typeof value !== 'object') return false;
  const { name, url } = value as Partial<FileReference>;
  // Limit downloads to host-served references. A tool must not turn a local path or an
  // arbitrary external URL into a download target.
  return typeof name === 'string' && name.trim().length > 0
    && typeof url === 'string' && /^\/(?!\/)[^\\\s\u0000-\u001f\u007f]+$/u.test(url);
}

export function ToolResultFiles({ text, label }: { text: string; label: string }) {
  // Only an explicit file list identifies downloadable output. Other JSON stays as text.
  if (!text.trimStart().startsWith('{')) return null;
  const value = orFallbackSync({ work: () => JSON.parse(text) as { files?: unknown }, fallback: null, step: 'Read tool result files' });
  if (!Array.isArray(value?.files)) return null;
  const files = value.files.filter(isFileReference);
  if (files.length === 0) return null;
  return (
    <ul aria-label={label}>
      {files.map(({ name, url }, index) => (
        <li key={index}><a href={url} download={name}>{name}</a></li>
      ))}
    </ul>
  );
}
