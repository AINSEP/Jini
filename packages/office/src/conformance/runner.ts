interface OfficeConformanceMatchers<Result> {
  toBe(expected: unknown): Result;
  toEqual(expected: unknown): Result;
  toHaveLength(expected: number): Result;
  toMatchObject(expected: object): Result;
  toBeUndefined(): Result;
}

/** Test registration and matchers used by the Office storage conformance suites. */
export interface OfficeConformanceRunner {
  describe(name: string, suite: () => void): void;
  it(name: string, test: () => Promise<void>): void;
  expect(value: unknown): OfficeConformanceMatchers<void> & {
    readonly resolves: OfficeConformanceMatchers<PromiseLike<void>>;
    readonly rejects: OfficeConformanceMatchers<PromiseLike<void>>;
  };
}
