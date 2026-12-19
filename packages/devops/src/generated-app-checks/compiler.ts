import { readFileSync } from 'node:fs';
import { dirname, join, posix } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

export const projectRoot = '/source/';
const libraryRoot = '/stdlib/';
const libraryDirectory = dirname(fileURLToPath(import.meta.resolve('typescript')));

function libraries(browser: boolean): Map<string, string> {
  const names = new Set(browser ? ['es2022', 'dom', 'dom.iterable'] : ['es2022']);
  const files = new Map<string, string>();
  for (const name of names) {
    const filename = `lib.${name}.d.ts`;
    const text = readFileSync(join(libraryDirectory, filename), 'utf8');
    files.set(libraryRoot + filename, text);
    // Only inspect references from the installed compiler's trusted declaration files.
    for (const reference of ts.preProcessFile(text).libReferenceDirectives) names.add(reference.fileName);
  }
  return files;
}

export function createSourceProgram(sources: ReadonlyMap<string, string>, browser: boolean) {
  const files = new Map([...sources, ...libraries(browser)]);
  const options: ts.CompilerOptions = {
    allowJs: true, checkJs: true, noLib: true, noResolve: true, noEmit: true, strictNullChecks: true,
    allowImportingTsExtensions: true, jsx: ts.JsxEmit.Preserve, skipLibCheck: true,
    types: [], module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, moduleResolution: ts.ModuleResolutionKind.Bundler,
  };
  const host: ts.CompilerHost = {
    fileExists: path => files.has(path),
    readFile: path => files.get(path),
    getCurrentDirectory: () => projectRoot,
    getDefaultLibFileName: () => libraryRoot + 'lib.es2022.d.ts',
    getCanonicalFileName: path => path,
    getNewLine: () => '\n',
    useCaseSensitiveFileNames: () => true,
    writeFile() { throw new Error('Source checks cannot emit files'); },
    resolveModuleNames: (names, from) => names.map(name => resolveLocal(name, from, options, files)),
    getSourceFile(path, version) {
      const text = files.get(path);
      // The compiler reads from this closed map, including for reference directives.
      if (text === undefined) return;
      const source = ts.createSourceFile(path, text, version, true);
      // Suppression directives cannot waive checks on generated source.
      if (path.startsWith(projectRoot)) Object.assign(source, { checkJsDirective: undefined, commentDirectives: undefined });
      return source;
    },
  };
  return ts.createProgram([...files.keys()], options, host);
}

function resolveLocal(name: string, from: string, options: ts.CompilerOptions, files: ReadonlyMap<string, string>) {
  // Avoid loading external packages or resolving paths outside the selected source set.
  if (!/^\.{1,2}\//u.test(name) || !posix.resolve(posix.dirname(from), name).startsWith(projectRoot)) return;
  return ts.resolveModuleName(name, from, options, {
    fileExists: path => files.has(path), readFile: path => files.get(path),
  }).resolvedModule;
}

const unavailable = new Set([2304, 2503, 2552, 2580, 2584, 2591, 2607, 2732, 2874, 2875, 7026]);

export function actionableDiagnostic(issue: ts.Diagnostic): issue is ts.DiagnosticWithLocation {
  if (!issue.file || issue.start === undefined || issue.category !== ts.DiagnosticCategory.Error || unavailable.has(issue.code)) return false;
  // Missing external packages and asset loaders are expected in a source-only type check.
  if (issue.code !== 2307) return true;
  const text = issue.file.text.slice(issue.start, issue.start + issue.length!).slice(1, -1);
  return /^\.{1,2}\//u.test(text) && !/\.(?:css|scss|sass|less|svg|png|jpe?g|gif|webp|json|vue)$/iu.test(text);
}
