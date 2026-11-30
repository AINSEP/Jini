import { expect, it } from 'vitest';
import { parsePnpmPackJson } from '../lib/pack-jini-packages.js';

const packed = JSON.stringify({ name: '@jini-ai/x', version: '1.0.0', filename: '/out/jini-ai-x-1.0.0.tgz', files: [{ path: 'package.json' }] }, null, 2);

it('reads plain pnpm pack --json output', () => {
  expect(parsePnpmPackJson({ stdout: `${packed}\n` })).toEqual({ filename: '/out/jini-ai-x-1.0.0.tgz' });
});

// Regression: a package with a prepack script made pnpm print its lifecycle banner and the script's
// own output on stdout before the JSON, and JSON.parse failed on the leading "> @jini-ai…".
it('skips prepack lifecycle output printed before the JSON, including brace-bearing lines', () => {
  const stdout = `\n> @jini-ai/x@1.0.0 prepack /repo/packages/x\n> node build.ts\n\n{"progress": 1}\n  {\n${packed}\n`;
  expect(parsePnpmPackJson({ stdout })).toEqual({ filename: '/out/jini-ai-x-1.0.0.tgz' });
});

it('names the problem in plain words when no tarball is described', () => {
  expect(() => parsePnpmPackJson({ stdout: '> @jini-ai/x prepack\nboom' })).toThrow(/printed no readable JSON object.*prepack/);
  expect(() => parsePnpmPackJson({ stdout: '{\n  "name": "@jini-ai/x"\n}' })).toThrow(/no "filename" naming the tarball/);
  expect(() => parsePnpmPackJson({ stdout: 'null' })).toThrow(/no "filename"/);
});
