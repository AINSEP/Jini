import { kernelSessionPoolMax, tableExists, withKernelSessionLock, type KyselyKernel } from "@jini-ai/db/kernel";
import { acquireOwnerLock, PgliteOwnerLockedError } from "@jini-ai/db/pglite";

import type { CommerceDatabasePort } from "../database.js";

/** The database port bound to `@jini-ai/db`, as the README shows a host doing it. */
export function databasePort(kernel: KyselyKernel<unknown>): CommerceDatabasePort {
  return {
    tableExists: ({ table }) => tableExists({ kernel, table }),
    sessionPoolMax: () => kernelSessionPoolMax({ kernel }),
    withSessionLock: ({ key, run }) => withKernelSessionLock({ kernel, key, run }),
    acquireLockFile: ({ directory, fileName }) => {
      try {
        return acquireOwnerLock({ dataDir: directory, lockFileName: fileName });
      } catch (error) {
        if (error instanceof PgliteOwnerLockedError) return null;
        throw error;
      }
    },
  };
}
