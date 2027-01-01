import { randomBytes, createHash } from "node:crypto";
import { join, resolve } from "node:path";
import {
  resolveApproval, type ApprovalAnswer, type ToolExecutionOptions,
} from "@jini-ai/core";
import type { SqliteReadableTable } from "../sql-query/index.js";
import { validateSqlInput } from "../sql-query/statement.js";
import { createCopyCoordinator } from "../sqlite/copy-coordinator.js";
import { runSqliteProcess, SqliteProcessInterruptedError } from "../sql-query/process.js";
import type { SqliteWriteEffect } from "./effects.js";
import { assertSnapshotId, cleanPendingSnapshot, requireSqliteWriteRuntime, type SqliteSnapshotOptions } from "./snapshots.js";
import type { SqliteMutationOptions, SqliteRestorePreview, SqliteWritePreview, SqliteWriteRequest } from "./types.js";

// Use one lane per database across mounted commands. Approval waits stay outside it.
const operations = createCopyCoordinator({});

export type { SqliteRowSample, SqliteTableEffect, SqliteWriteEffect } from "./effects.js";
export { createDatabaseQuiescence } from "./quiescence.js";
export type { DatabaseConnectionLifecycle, DatabaseQuiescence } from "./quiescence.js";

export type SqliteChangeCard = {
  readonly kind: "sqlite-write";
  readonly title: string;
  readonly sql: string;
  readonly effect: SqliteWriteEffect;
  readonly restore: string;
  readonly expiresAt: string;
} | {
  readonly kind: "sqlite-restore";
  readonly title: string;
  readonly snapshotId: string;
  readonly warning: string;
  readonly expiresAt: string;
};

/** Implemented by the core createApprovalProposalStore for the authenticated owner dialog. */
export interface SqliteChangeApproval {
  request(required: { description: SqliteChangeCard; signal: AbortSignal }, options: { timeoutMs: number }): Promise<ApprovalAnswer>;
}

export interface SqliteWriteOptions {
  readonly filePath: string;
  readonly writable: readonly SqliteReadableTable[];
  readonly readable?: readonly SqliteReadableTable[];
  readonly protectedTables?: readonly string[];
  readonly exactSecrets?: readonly string[];
  readonly foreignKeys: boolean;
  readonly approval: SqliteChangeApproval;
  /** Read the active human approval from trusted host storage for this schedule and database. */
  readonly readScheduledApproval?: (key: {
    readonly scheduleId: string;
    readonly filePath: string;
  }) => Promise<{ readonly sql: string } | null>;
  readonly snapshotDirectory: string;
  readonly snapshotKeepCount?: number;
  readonly snapshotKeepBytes?: number;
  readonly timeoutMs?: number;
  readonly approvalTimeoutMs?: number;
  readonly maxRows?: number;
  readonly maxDatabaseBytes?: number;
  /** Drain and close every live connection, prevent opens, run the callback, then reopen. */
  readonly withDatabaseQuiesced?: <T>(work: () => Promise<T>) => Promise<T>;
}

interface CallOptions extends Pick<ToolExecutionOptions, "onApprovalStateChange"> {
  readonly signal?: AbortSignal | undefined;
}

type Cancelled = { readonly cancelled: true; readonly note: string };
export interface SqliteWriteReceipt {
  readonly effect: Omit<SqliteWriteEffect, "samples">;
  readonly snapshotId: string;
}
export interface SqliteRestoreReceipt {
  readonly restored: string;
  readonly snapshotId: string;
  readonly retentionWarning?: string;
}

export interface SqliteWriteCommands {
  write(sql: string, options?: CallOptions & { readonly scheduleId?: string }): Promise<SqliteWriteReceipt | Cancelled>;
  restore(snapshotId: string, options?: CallOptions): Promise<SqliteRestoreReceipt | Cancelled>;
}

function positive(name: string, value: number, max = Number.MAX_SAFE_INTEGER): number {
  if (!Number.isSafeInteger(value) || value < 1 || value > max) throw new RangeError(`${name} must be an integer from 1 to ${max}.`);
  return value;
}

function snapshotOptions(opts: SqliteWriteOptions): SqliteSnapshotOptions {
  const filePath = resolve(opts.filePath);
  const namespace = createHash("sha256").update(filePath).digest("hex").slice(0, 24);
  return {
    filePath,
    directory: join(resolve(opts.snapshotDirectory), `sql-query-${namespace}`),
    keepCount: positive("snapshotKeepCount", opts.snapshotKeepCount ?? 5),
    keepBytes: positive("snapshotKeepBytes", opts.snapshotKeepBytes ?? 512 * 1024 * 1024),
    maxDatabaseBytes: positive("maxDatabaseBytes", opts.maxDatabaseBytes ?? 128 * 1024 * 1024),
  };
}

function mutationOptions(opts: SqliteWriteOptions): SqliteMutationOptions {
  return {
    writable: structuredClone(opts.writable),
    readable: structuredClone(opts.readable ?? []),
    protectedTables: [...(opts.protectedTables ?? [])],
    exactSecrets: [...(opts.exactSecrets ?? [])],
    foreignKeys: opts.foreignKeys,
    maxRows: positive("maxRows", opts.maxRows ?? 100),
  };
}

function newSnapshotId(): string {
  return `${String(Date.now()).padStart(13, "0")}-${randomBytes(16).toString("hex")}`;
}

function cancelled(answer: ApprovalAnswer): Cancelled | undefined {
  if (answer.confirmed && answer.respondedBy !== "agent") return;
  const expired = !answer.confirmed && answer.reason === "expired";
  return { cancelled: true, note: expired ? "Approval expired. Nothing was changed." : "The change did not receive human approval. Nothing was changed." };
}

function approvalPrompt(approval: SqliteWriteOptions["approval"], approvalTimeoutMs: number) {
  return async function ask(card: SqliteChangeCard, call: CallOptions): Promise<Cancelled | undefined> {
    const expiry = AbortSignal.timeout(approvalTimeoutMs);
    const signal = call.signal ? AbortSignal.any([call.signal, expiry]) : expiry;
    const start = performance.now();
    const answer = await resolveApproval({ signal, askHuman: () =>
      approval.request({ description: card, signal }, { timeoutMs: approvalTimeoutMs }),
    }, call);
    if (expiry.aborted || performance.now() - start >= approvalTimeoutMs) return cancelled({ confirmed: false, reason: "expired" });
    return cancelled(answer);
  };
}

/** A host-owned command surface. Even trusted hosts use the human approval path. */
export function createSqliteWriteCommands(options: SqliteWriteOptions): SqliteWriteCommands {
  requireSqliteWriteRuntime();
  if (!options.filePath || options.filePath === ":memory:") throw new Error("A file-backed SQLite database is required.");
  if (typeof options.foreignKeys !== "boolean") throw new Error("Set foreignKeys to the host connection's setting.");
  const snapshots = snapshotOptions(options);
  const mutation = mutationOptions(options);
  const timeoutMs = positive("timeoutMs", options.timeoutMs ?? 5_000, 0x7fff_ffff);
  const approvalTimeoutMs = positive("approvalTimeoutMs", options.approvalTimeoutMs ?? 120_000, 0x7fff_ffff);
  const ask = approvalPrompt(options.approval, approvalTimeoutMs);
  const readScheduledApproval = options.readScheduledApproval;
  const quiesce = options.withDatabaseQuiesced;

  function exclusive<T>(work: () => Promise<T>): Promise<T> {
    return operations.runExclusive({ opsDir: snapshots.filePath, work });
  }

  function perform<T>(request: SqliteWriteRequest, signal?: AbortSignal): Promise<T> {
    return runSqliteProcess("../sql-write/write-child", request, timeoutMs, signal);
  }

  async function apply<T>(request: Extract<SqliteWriteRequest, { snapshotId: string }>, signal?: AbortSignal): Promise<T> {
    try {
      return await perform<T>(request, signal);
    } catch (error) {
      if (error instanceof SqliteProcessInterruptedError) {
        throw new Error(`${error.message} Verify the database before retrying. Recovery snapshot ID if saved: ${request.snapshotId}.`);
      }
      throw error;
    } finally {
      await cleanPendingSnapshot(snapshots, request.snapshotId);
    }
  }

  async function checkSchedule(scheduleId: string, sql: string): Promise<Cancelled | undefined> {
    const grant = await readScheduledApproval?.({ scheduleId, filePath: snapshots.filePath });
    if (grant?.sql === sql) return undefined;
    return { cancelled: true, note: "This schedule needs human approval for this exact SQL statement. Nothing was changed." };
  }

  return {
    async write(sql, call = {}) {
      const { scheduleId } = call;
      validateSqlInput(sql, 16 * 1024);
      const preview = await exclusive(() => perform<SqliteWritePreview>({ ...snapshots, ...mutation, action: "preview", sql }, call.signal));
      if (scheduleId !== undefined) {
        return exclusive(async () => {
          const stop = await checkSchedule(scheduleId, sql);
          if (stop) return stop;
          return apply<SqliteWriteReceipt>({ ...snapshots, ...mutation, action: "write", sql, preview, snapshotId: newSnapshotId() }, call.signal);
        });
      }
      const stop = await ask({
        kind: "sqlite-write",
        title: "Approve this SQLite write",
        sql,
        effect: preview.effect,
        restore: "Before writing, the command saves a recovery snapshot. Use the restore command with the snapshot ID from the write receipt.",
        expiresAt: new Date(Date.now() + approvalTimeoutMs).toISOString(),
      }, call);
      if (stop) return stop;
      // The approved payload is local to this invocation and is never accepted
      // from tool input or the dialog response. A second call must preview again.
      return exclusive(() => apply<SqliteWriteReceipt>({ ...snapshots, ...mutation, action: "write", sql, preview, snapshotId: newSnapshotId() }, call.signal));
    },
    async restore(targetId, call = {}) {
      assertSnapshotId(targetId);
      if (!quiesce) throw new Error("SQLite restore requires a host hook that closes and reopens the live database connections.");
      const preview = await exclusive(() => perform<SqliteRestorePreview>({ ...snapshots, action: "preview-restore", targetId }, call.signal));
      const stop = await ask({
        kind: "sqlite-restore",
        title: "Approve this SQLite restore",
        snapshotId: targetId,
        warning: "Changes made after this snapshot will be lost. The command saves a new snapshot of the current database first.",
        expiresAt: new Date(Date.now() + approvalTimeoutMs).toISOString(),
      }, call);
      if (stop) return stop;
      const request = { ...snapshots, action: "restore", targetId, preview, snapshotId: newSnapshotId() } as const;
      let used = false;
      return exclusive(() => quiesce(() => {
        if (used) throw new Error("This SQLite restore approval was already used.");
        used = true;
        return apply<SqliteRestoreReceipt>(request, call.signal);
      }));
    },
  };
}
