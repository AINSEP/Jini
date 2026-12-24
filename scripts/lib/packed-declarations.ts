/** A shipped declaration that imports an unshipped file leaves a host with a type error, or a silent `any`. */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, posix } from 'node:path';
import ts from 'typescript';

const DECLARATION = /\.d\.[mc]?ts$/;

/** Read every declaration file of a packed archive.
 * @param required The `.tgz` and its tar inventory. @returns Text by inventory path.
 * @throws tar/I/O errors. @complexity One extraction; scratch bytes are removed on every exit.
 */
export function readPackedDeclarations(
  { archive, packedPaths }: { archive: string; packedPaths: readonly string[] }, _options: Record<string, never> = {},
): ReadonlyMap<string, string> {
  const scratch = mkdtempSync(join(tmpdir(), 'jini-packed-declarations-'));
  try {
    execFileSync('tar', ['-xzf', archive, '-C', scratch]);
    return new Map(packedPaths.filter(path => DECLARATION.test(path)).map(path => [path, readFileSync(join(scratch, path), 'utf8')]));
  } finally { rmSync(scratch, { recursive: true, force: true }); }
}

/** The files a relative specifier may stand for, seen from a declaration. */
function candidates(target: string): string[] {
  const script = /\.([mc]?)js$/.exec(target);
  if (!script) return [target, `${target}.d.ts`, `${target}/index.d.ts`];
  const stem = target.slice(0, -script[0].length);
  return [`${stem}.d.${script[1]}ts`, `${stem}.${script[1]}ts`, `${stem}.tsx`];
}

/** Require every relative import of a shipped declaration to ship too. Comments and strings are not imports.
 * @param required The packed inventory and its declaration texts; package specifiers are not checked.
 * @throws TypeError naming each declaration and the import it cannot resolve.
 * @complexity O(F + B) for F packed files and B declaration bytes; no I/O.
 */
export function assertPackedDeclarationImports(
  { name, packedPaths, declarations }: { name: string; packedPaths: readonly string[]; declarations: ReadonlyMap<string, string> },
  _options: Record<string, never> = {},
): void {
  const shipped = new Set(packedPaths);
  const missing = [...declarations].flatMap(([file, text]) => ts.preProcessFile(text, true, true).importedFiles
    .filter(({ fileName }) => fileName.startsWith('.') && !candidates(posix.join(posix.dirname(file), fileName)).some(path => shipped.has(path)))
    .map(({ fileName }) => `${file.replace(/^(?:\.\/)?package\//, '')} -> ${fileName}`));
  if (missing.length) throw new TypeError(`${name}: shipped declarations import files missing from the tarball: ${missing.join(', ')}`);
}
