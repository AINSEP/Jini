import { File as NativeFile } from "node:buffer";
import { expect, it, vi } from "vitest";
import { AdminApiError } from "@jini-ai/core/admin-runtime";
import { prepareSkillUpload } from "../skill-upload.js";
import { skillFailure } from "../skill-failure.js";

it("keeps a synchronous untyped browser exception on the safe fallback path", async () => {
  const cause = "reader unavailable";
  const file = Object.assign(new NativeFile([], "SKILL.md"), { arrayBuffer: () => { throw cause; } });
  const files = [file] as unknown as File[];
  const error: unknown = await prepareSkillUpload({ files }).catch(error => error);
  expect(error).toBe(cause);
  const describeApiError = vi.fn(({ fallback }: { e: unknown; fallback: string }) => fallback);
  const failure = skillFailure({
    ApiError: AdminApiError, error, message: "Could not read skill.", t: key => key,
    describeApiError, redactionOptions: {},
  });
  expect(failure.message).toBe("Could not read skill.");
  expect(describeApiError).toHaveBeenCalledExactlyOnceWith({ e: error, fallback: "Could not read skill." });
});
