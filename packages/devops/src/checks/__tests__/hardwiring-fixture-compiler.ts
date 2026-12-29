import ts from 'typescript';

// These declaration fixtures exercise real module resolution and symbol checking. They have no
// ambient dependencies, so each program can use ES5 without parsing the runner's DOM or Node types.
export const fixtureCompiler = {
  ...ts,
  createProgram: (entries: readonly string[], options: ts.CompilerOptions) =>
    ts.createProgram(entries, { ...options, types: [], lib: ['lib.es5.d.ts'] }),
} as typeof ts;
