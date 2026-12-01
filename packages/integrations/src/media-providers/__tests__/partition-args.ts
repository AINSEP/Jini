/** Fixture composition helper; production APIs expose the two records directly. */
export function partitionArgs<T extends object, K extends keyof T>({ value, requiredKeys }: { value: T; requiredKeys: readonly K[] }, _optional: Record<string, never> = {}): [Pick<T, K>, Omit<T, K>] {
  const required: Partial<T> = {};
  const optional: Partial<T> = {};
  for (const key of Object.keys(value) as (keyof T)[]) {
    ((requiredKeys as readonly (keyof T)[]).includes(key) ? required : optional)[key] = value[key];
  }
  return [required as Pick<T, K>, optional as Omit<T, K>];
}
