import { recordFailureCopy, type ErrorReporter } from "@jini-ai/core/errors/reporter";
import {
  MAX_REVOCATIONS,
  isRevoked,
  type PublishTrustRevocationPort,
  type RevocationRead,
  type RevocationWrite,
} from "./revocations.js";
import type { StorageKernel } from "@jini-ai/core/contracts/storage";
import type { Kysely } from "kysely";

/**
 * @file Durable deny store for zero-setup publishing authentication: one Kysely query body for
 * every dialect (storage plan §4, ADR-066) over `publish_trust_revocations`.
 *
 * The site content database is the only backing store deliberately selected here. Its loss is
 * already a visible content-loss outage, so no host can accidentally turn a deploy into a silent
 * reconnect by forgetting to mount a second directory. {@link SqlPublishTrustRevocationStore.assertAvailable}
 * proves the table is readable; a composition root runs it while booting (through
 * {@link publishTrustRevocationStoreFor}), before it can listen for publishes.
 *
 * `revoke`/`restore` read the list and write in one kernel transaction under
 * `lockKey("publish_trust_revocations")`, so the `MAX_REVOCATIONS` cap and the "already revoked"
 * check hold against a concurrent writer on every dialect.
 */

const LOCK_KEY = "publish_trust_revocations";

export interface PublishTrustRevocationDatabase {
  publish_trust_revocations: { source_installation_id: string; revoked_at: string; note: string | null };
}

export class SqlPublishTrustRevocationStore<DB extends PublishTrustRevocationDatabase> implements PublishTrustRevocationPort {
  protected readonly kernel: StorageKernel<Kysely<PublishTrustRevocationDatabase>, unknown>;

  constructor({ kernel }: { kernel: StorageKernel<Kysely<DB>, unknown> }, private readonly options: { reporter?: Pick<ErrorReporter, "record"> } = {}) {
    this.kernel = kernel as unknown as StorageKernel<Kysely<PublishTrustRevocationDatabase>, unknown>;
  }

  /**
   * The boot-time "deny store unreadable" error.
   * Throws when the deny store cannot be read (missing table, closed database): boot must stop.
   */
  async assertAvailable(): Promise<void> {
    try {
      await this.kernel.run((db) => db.selectFrom("publish_trust_revocations").select("source_installation_id").limit(1).execute());
    } catch (error) {
      throw new Error(this.failureCopy({ failure: error, step: "Read revocations at startup", message: "Publish trust revocations could not be read during startup." }));
    }
  }

  async list(): Promise<RevocationRead> {
    try {
      const rows = await this.kernel.run((db) =>
        db.selectFrom("publish_trust_revocations")
          .select(["source_installation_id", "revoked_at", "note"])
          .orderBy("revoked_at", "asc")
          .orderBy("source_installation_id", "asc")
          // Read one extra row to detect overflow and refuse the whole list.
          .limit(MAX_REVOCATIONS + 1)
          .execute()
      );
      if (rows.length > MAX_REVOCATIONS) {
        return { ok: false, reason: `revocation list holds more than ${MAX_REVOCATIONS} records` };
      }
      const revocations = rows.map((row) => ({ sourceInstallationId: row.source_installation_id, revokedAt: row.revoked_at, note: row.note }));
      return { ok: true, revocations };
    } catch (error) {
      return {
        ok: false,
        reason: this.failureCopy({ failure: error, step: "Read revocations", message: "The list of disconnected computers could not be read." }),
      };
    }
  }

  async revoke(input: {
    readonly sourceInstallationId: string;
    readonly nowIso: string;
    readonly note?: string;
  }): Promise<RevocationWrite> {
    return this.kernel.transaction(async () => {
      await this.kernel.lockKey(LOCK_KEY);
      const current = await this.list();
      if (!current.ok) return current;
      if (isRevoked({ revocations: current.revocations, sourceInstallationId: input.sourceInstallationId })) {
        return { ok: true, revocations: current.revocations, changed: false };
      }
      if (current.revocations.length >= MAX_REVOCATIONS) {
        return { ok: false, reason: `this site already lists ${MAX_REVOCATIONS} disconnected computers` };
      }

      const revocation = { sourceInstallationId: input.sourceInstallationId, revokedAt: input.nowIso, note: input.note ?? null };
      try {
        await this.kernel.run((db) =>
          db
            .insertInto("publish_trust_revocations")
            .values({ source_installation_id: revocation.sourceInstallationId, revoked_at: revocation.revokedAt, note: revocation.note })
            .execute()
        );
        return { ok: true, revocations: [...current.revocations, revocation], changed: true };
      } catch (error) {
        return {
          ok: false,
          reason: this.failureCopy({ failure: error, step: "Change revocations", message: "The disconnected-computer list could not be updated. Refresh it before trying again." }),
        };
      }
    });
  }

  async restore(input: { readonly sourceInstallationId: string }): Promise<RevocationWrite> {
    return this.kernel.transaction(async () => {
      await this.kernel.lockKey(LOCK_KEY);
      const current = await this.list();
      if (!current.ok) return current;
      if (!isRevoked({ revocations: current.revocations, sourceInstallationId: input.sourceInstallationId })) {
        return { ok: true, revocations: current.revocations, changed: false };
      }

      try {
        await this.kernel.run((db) =>
          db.deleteFrom("publish_trust_revocations").where("source_installation_id", "=", input.sourceInstallationId).execute()
        );
        return {
          ok: true,
          revocations: current.revocations.filter((revocation) => revocation.sourceInstallationId !== input.sourceInstallationId),
          changed: true,
        };
      } catch (error) {
        return {
          ok: false,
          reason: this.failureCopy({ failure: error, step: "Change revocations", message: "The disconnected-computer list could not be updated. Refresh it before trying again." }),
        };
      }
    });
  }
  private failureCopy({ failure, message, step }: { failure: unknown; message: string; step: string }): string {
    return recordFailureCopy({ error: failure, step, message, operation: "publish.revocations" }, this.options);
  }
}

/** The deny store on `kernel`'s database, whichever dialect, after proving it is readable. */
export async function publishTrustRevocationStoreFor<DB extends PublishTrustRevocationDatabase>({ kernel }: { kernel: StorageKernel<Kysely<DB>, unknown> }, optional: { reporter?: Pick<ErrorReporter, "record"> } = {}): Promise<SqlPublishTrustRevocationStore<DB>> {
  const store = new SqlPublishTrustRevocationStore({ kernel }, optional);
  await store.assertAvailable();
  return store;
}
