import { projectRoot } from './compiler.js';

export function sourceMap(sources: Readonly<Record<string, string>>): Map<string, string> {
  // Ambient declarations supplied by the app can hide type errors in implementation files.
  const files = Object.entries(sources).filter(([path]) => !/\.d\.[cm]?ts$/u.test(path));
  // Bound the in-memory corpus before creating compiler or linter state.
  if (!files.length || files.length > 300) throw new Error('Expected 1 to 300 source files');
  let size = 0;
  const validated = new Map<string, string>();
  for (const [path, text] of files.sort(([a], [b]) => a.localeCompare(b))) {
    if (!/^(?:[\w@()+[\]-][\w@.()+[\]-]*\/)*[\w@()+[\]-][\w@.()+[\]-]*\.[cm]?[jt]sx?$/u.test(path)) {
      throw new Error('Expected a safe relative JavaScript or TypeScript source path');
    }
    // Both analyzers must examine every selected file. Lint always ignores dependency directories.
    if (path.split('/').includes('node_modules')) throw new Error('Dependency files are outside the source check');
    size += Buffer.byteLength(text);
    if (size > 2_000_000) throw new Error('Source corpus exceeds 2 MB');
    validated.set(projectRoot + path, text);
  }
  return validated;
}

