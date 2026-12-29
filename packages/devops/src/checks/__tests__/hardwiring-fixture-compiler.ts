import { dirname, join, resolve } from 'node:path';
import ts from 'typescript';

// These declaration fixtures exercise real module resolution and symbol checking. They have no
// ambient dependencies, so each program can use ES5 without parsing the runner's DOM or Node types.
// Keep each fixture's program and resolution fresh. Only the installed, immutable ES5 library
// is shared so repeated declarations do not spend each test's budget reparsing it.
const library = 'lib.es5.d.ts';
let parsedLibrary: ts.SourceFile | undefined;

function createFixtureProgram(entries: readonly string[], options: ts.CompilerOptions) {
  const fixtureOptions = { ...options, types: [], lib: [library] };
  const host = ts.createCompilerHost(fixtureOptions);
  const { getSourceFile } = host;
  const libraryPath = join(dirname(host.getDefaultLibFileName(fixtureOptions)), library);
  host.getSourceFile = (file, languageVersion, onError, shouldCreateNewSourceFile) => {
    if (resolve(file) !== libraryPath || shouldCreateNewSourceFile) {
      return getSourceFile(file, languageVersion, onError, shouldCreateNewSourceFile);
    }
    return parsedLibrary ??= getSourceFile(file, languageVersion, onError);
  };
  return ts.createProgram(entries, fixtureOptions, host);
}

export const fixtureCompiler = {
  ...ts,
  createProgram: createFixtureProgram,
} as typeof ts;
