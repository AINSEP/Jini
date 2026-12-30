import { dirname, join, resolve } from 'node:path';
import ts from 'typescript';

// These declaration fixtures exercise real module resolution and symbol checking. They have no
// ambient dependencies, so each program can use ES5 without parsing the runner's DOM or Node types.
const library = 'lib.es5.d.ts';
const libraryOptions = { types: [], lib: [library] };
const libraryFile = join(dirname(ts.getDefaultLibFilePath(libraryOptions)), library);

// Prepare the installed library and its references once per worker. Every inventory still builds
// its own program and resolves and checks the declarations written by that particular fixture.
const standardLibraries = new Map(
  ts.createProgram([libraryFile], libraryOptions).getSourceFiles().map(source => [resolve(source.fileName), source]),
);

function createFixtureProgram(entries: readonly string[], options: ts.CompilerOptions) {
  const fixtureOptions = { ...options, ...libraryOptions };
  const host = ts.createCompilerHost(fixtureOptions);
  const { getSourceFile } = host;
  host.getSourceFile = (file, languageVersion, onError, shouldCreateNewSourceFile) => {
    const cached = shouldCreateNewSourceFile ? undefined : standardLibraries.get(resolve(file));
    return cached ?? getSourceFile(file, languageVersion, onError, shouldCreateNewSourceFile);
  };
  return ts.createProgram(entries, fixtureOptions, host);
}

export const fixtureCompiler = {
  ...ts,
  createProgram: createFixtureProgram,
} as typeof ts;
