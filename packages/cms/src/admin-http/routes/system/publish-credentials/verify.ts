import { defineJsonRoute, ok } from "@jini-ai/core/contracts/server";
import { recordFailureCopy } from "@jini-ai/core/errors/reporter";
import { RouteRefusalError } from "@jini-ai/core/errors/route-refusal";

import { credentialRouteInput, defaultCredentialRows, withCredentialStoreErrors, type CredentialRouteInput } from "../credential-routes-shared.js";
import {
  authorizePublishCredentials, PUBLISH_CREDENTIALS_BASE_PATH,
  type DescribePublishCredential, type PublishCredentialBaseDeps, type PublishCredentialVerification, type VerifyPublishCredential,
} from "./shared.js";

/** @file `POST …/:id/verify`: re-run the saved credential's provider probe on demand. */

export interface PublishCredentialVerifyRouteDeps extends PublishCredentialBaseDeps {
  describeCredential: DescribePublishCredential;
  verifyAfterSave: VerifyPublishCredential;
}

export const publishCredentialVerifyRoute = defineJsonRoute<CredentialRouteInput, { verification: PublishCredentialVerification | undefined }, PublishCredentialVerifyRouteDeps, unknown>({
  method: "post",
  path: `${PUBLISH_CREDENTIALS_BASE_PATH}/:id/verify`,
  parse: credentialRouteInput,
  handle: async ({ input, deps, authorize }, { reporter } = {}) => {
    await authorizePublishCredentials({ authorize });
    // The lookup never decrypts; the ladder is for the verification's decrypt step, which (unlike the
    // provider probe itself) may throw — the same store-error mapping the save routes apply.
    const verification = await withCredentialStoreErrors({ reporter, rows: defaultCredentialRows({ deps }), run: async () => {
      const existing = await deps.describeCredential({ workspaceId: deps.workspaceId, id: input.id });
      if (!existing) {
        const detail = recordFailureCopy({
          error: new Error("Publish credential lookup returned no row"),
          operation: "credentials.store", step: "Find publish credential for verification",
          message: "This credential could not be found. Refresh the credential list.",
        }, { reporter });
        throw new RouteRefusalError({ status: 404, body: { error: "NOT_FOUND", detail } });
      }
      return deps.verifyAfterSave({ id: existing.id });
    } });
    return ok({ value: { verification } });
  },
});
