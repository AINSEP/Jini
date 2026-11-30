import { describe, expect, it } from 'vitest';
import { reviewAssertionChanges } from '../review-test-assertions.js';

describe('read-only assertion review', () => {
  it('pins revisions, scopes git reads and includes deleted tests', () => {
    const commands: string[][] = [];
    const responses = new Map([
      ['rev-parse --verify --end-of-options base^{commit}', 'a'.repeat(40)],
      ['rev-parse --verify --end-of-options HEAD^{commit}', 'b'.repeat(40)],
      [`diff --name-status -z --no-renames ${'a'.repeat(40)} ${'b'.repeat(40)} -- packages/daemon/src`,
        'M\0packages/daemon/src/a.test.ts\0D\0packages/daemon/src/deleted.test.ts\0M\0packages/daemon/src/index.ts\0'],
      [`show ${'a'.repeat(40)}:packages/daemon/src/a.test.ts`, "it('keeps', () => { expect(result).toBe(1); });"],
      [`show ${'b'.repeat(40)}:packages/daemon/src/a.test.ts`, "it('keeps', () => { expect(result).toBeDefined(); });"],
      [`show ${'a'.repeat(40)}:packages/daemon/src/deleted.test.ts`, "it('gone', () => { expect(result).toBe(2); });"],
    ]);
    const git = ({ args }: { args: string[] }) => {
      commands.push(args);
      const output = responses.get(args.join(' '));
      if (output === undefined) throw new Error(`Unexpected git read: ${args.join(' ')}`);
      return output;
    };
    const report = reviewAssertionChanges({ base: 'base', head: 'HEAD', paths: ['packages/daemon/src'] }, { git });
    expect(report.base).toBe('a'.repeat(40));
    expect(report.head).toBe('b'.repeat(40));
    expect(report.files.map(file => file.file)).toEqual(['packages/daemon/src/a.test.ts', 'packages/daemon/src/deleted.test.ts']);
    expect(report.sample.required).toEqual(['packages/daemon/src/a.test.ts', 'packages/daemon/src/deleted.test.ts']);
    expect(report.files[1]!.after).toEqual({ registrations: 0, assertions: 0 });
    expect(commands).toHaveLength(6);
  });

  it('reads an added test with spaces in its filename without looking for a nonexistent base blob', () => {
    const calls: string[][] = [];
    const output = ['a'.repeat(40), 'b'.repeat(40), 'A\0scripts/__tests__/new case.spec.mts\0',
      "test('added', () => { expect(result).toBe(42); });"];
    const report = reviewAssertionChanges({ base: 'base', head: 'HEAD', paths: ['scripts/__tests__'] }, {
      git: ({ args }) => { calls.push(args); return output.shift()!; },
    });
    expect(report.files.map(file => file.before)).toEqual([{ registrations: 0, assertions: 0 }]);
    expect(report.sample).toEqual({ required: [], sampled: ['scripts/__tests__/new case.spec.mts'] });
    expect(calls[3]).toEqual(['show', `${'b'.repeat(40)}:scripts/__tests__/new case.spec.mts`]);
    expect(calls).toHaveLength(4);
  });

  it.each([[], ['.'], ['/absolute/path'], ['packages/../scripts'], ['--all'], [':(top)**']].map(paths => ({ paths })))(
    'rejects an unscoped or ambiguous path list $paths before reading git', ({ paths }) => {
      expect(() => reviewAssertionChanges({ base: 'base', head: 'HEAD', paths }, {
        git: () => { throw new Error('Git must not be read for invalid scope'); },
      })).toThrow('Pass explicit repository-relative package, script or test paths after --');
    },
  );

  it('propagates missing historical revisions instead of reporting an empty successful sample', () => {
    expect(() => reviewAssertionChanges({ base: 'missing', head: 'HEAD', paths: ['scripts'] }, {
      git: () => { throw new Error('Revision missing is unavailable in this clone'); },
    })).toThrow('Revision missing is unavailable in this clone');
  });
});
