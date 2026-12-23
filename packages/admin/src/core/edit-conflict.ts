import { VERSION_CONFLICT_CODE } from "@jini-ai/core/optimistic-concurrency";

// Hosts may supply their own transport error class, but the response code is shared.
export function isEditConflict(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === VERSION_CONFLICT_CODE;
}
