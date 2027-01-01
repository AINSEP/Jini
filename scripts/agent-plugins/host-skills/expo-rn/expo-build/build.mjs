/** A client adapter wraps only a typed EAS submission refusal, never a job failure. */
export class BuildRefusal extends Error {
  /** @param {'rate-limit'|'quota'|'queue-limit'} kind @param {unknown} cause */
  constructor(kind, cause) {
    super(kind, { cause });
    this.kind = kind;
  }
}

const capacity = new Set(['rate-limit', 'quota', 'queue-limit']);

/**
 * @template T
 * @param {{ submit: () => Promise<T>, local?: () => Promise<T>, platform?: string }} ports
 */
export async function submitExpoBuild({ submit, local, platform = process.platform }) {
  try {
    return await submit();
  } catch (error) {
    if (!(error instanceof BuildRefusal)) throw error;
    if (platform !== 'darwin' || !local || !capacity.has(error.kind)) throw error.cause;
    return local();
  }
}
