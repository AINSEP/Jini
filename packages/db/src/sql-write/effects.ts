import { createHash, randomBytes, type Hash } from "node:crypto";
import { serialize } from "node:v8";
import type { DatabaseSync, SQLOutputValue } from "node:sqlite";
import { redactSecrets } from "@jini-ai/core";
import { sqliteName } from "../sql-query/policy.js";
import type { WritableTable } from "./policy.js";

const operations = ["insert", "update", "delete"] as const;
type Operation = typeof operations[number];
type Cell = string | number | null;

export interface SqliteTableEffect {
  readonly table: string;
  insert: number;
  update: number;
  delete: number;
}

export interface SqliteRowSample {
  readonly table: string;
  readonly operation: Operation;
  readonly before: Record<string, Cell> | null;
  readonly after: Record<string, Cell> | null;
}

export interface SqliteWriteEffect {
  readonly tables: readonly SqliteTableEffect[];
  readonly directRows: number;
  readonly indirectRows: number;
  readonly samples: readonly SqliteRowSample[];
}

function quote(name: string): string {
  return '"' + name.replaceAll('"', '""') + '"';
}

function imageSql(fn: string, side: string, columns: readonly string[]): string {
  return columns.map((name, index) => `SELECT ${fn}(${index}, ${side === "OLD" ? 0 : 1}, ${side}.${quote(name)});`).join("\n");
}

function sampleValue(value: SQLOutputValue, secrets: readonly string[]): Cell {
  if (typeof value === "string") {
    if (Buffer.byteLength(value) > 512) return "[value too large to preview]";
    return redactSecrets({ input: value }, { exactSecrets: [...secrets] });
  }
  if (typeof value === "bigint") return value.toString();
  if (value instanceof Uint8Array) return "[binary value withheld]";
  return value;
}

function fingerprint(hash: Hash, values: SQLOutputValue[]): void {
  const bytes = serialize(values);
  hash.update(String(bytes.length));
  hash.update(":");
  hash.update(bytes);
}

export function captureEffects(db: DatabaseSync, tables: readonly WritableTable[], options: {
  maxRows: number;
  exactSecrets: readonly string[];
}) {
  // Random names distinguish package-owned instrumentation from application triggers
  // and agent CTEs in SQLite's shared authorizer context field.
  const fn = "sql_query_capture_" + randomBytes(16).toString("hex");
  const triggers = new Map<string, string>();
  const hash = createHash("sha256");
  const counts = tables.map(({ table }) => ({ table, insert: 0, update: 0, delete: 0 }));
  const samples: SqliteRowSample[] = [];
  let rows = 0;
  let limitReached = false;
  let current: WritableTable | undefined;
  let sample: SqliteRowSample | undefined;

  db.function(fn, { useBigIntArguments: true, varargs: true }, (...values) => {
    fingerprint(hash, values);
    if (values.length === 2) startRow(Number(values[0]), Number(values[1]));
    else appendSample(Number(values[0]), Number(values[1]), values[2] ?? null);
    return null;
  });
  tables.forEach((table, tableIndex) => {
    operations.forEach((operation, operationIndex) => {
      const name = `${fn}_${tableIndex}_${operationIndex}`;
      triggers.set(name, sqliteName(table.table));
      const before = operation === "insert" ? "" : imageSql(fn, "OLD", table.allColumns);
      const after = operation === "delete" ? "" : imageSql(fn, "NEW", table.allColumns);
      db.exec(`CREATE TEMP TRIGGER ${name} AFTER ${operation} ON main.${quote(table.table)} BEGIN
        SELECT ${fn}(${tableIndex}, ${operationIndex});
        ${before}
        ${after}
      END`);
    });
  });

  function startRow(tableIndex: number, operationIndex: number): void {
    rows++;
    if (rows > options.maxRows) {
      limitReached = true;
      throw new Error("SQLite write row limit reached.");
    }
    const operation = operations[operationIndex]!;
    counts[tableIndex]![operation]++;
    current = tables[tableIndex];
    sample = undefined;
    if (samples.length === 3) return;
    sample = {
      table: current!.table,
      operation,
      before: operation === "insert" ? null : Object.create(null) as Record<string, Cell>,
      after: operation === "delete" ? null : Object.create(null) as Record<string, Cell>,
    };
    samples.push(sample);
  }

  function appendSample(columnIndex: number, side: number, value: SQLOutputValue): void {
    const row = side === 0 ? sample?.before : sample?.after;
    if (!row || !current) return;
    const name = current.allColumns[columnIndex]!;
    if (!current.columns.has(sqliteName(name))) return;
    if (Object.keys(row).length >= 8) return;
    row[name] = sampleValue(value, options.exactSecrets);
  }

  return {
    fn, triggers,
    limitReached: () => limitReached,
    finish(directRows: number, totalRows: number): { effect: SqliteWriteEffect; fingerprint: string } {
      // A trigger can alter control flow. The independent SQLite total prevents a
      // partial observation from being presented as an accurate approval preview.
      if (rows !== totalRows || directRows > totalRows) {
        throw new Error("SQLite write refused because its row counts could not be verified.");
      }
      return {
        effect: {
          tables: counts.filter(({ insert, update, delete: deleted }) => insert + update + deleted > 0),
          directRows,
          indirectRows: totalRows - directRows,
          samples,
        },
        fingerprint: hash.digest("hex"),
      };
    },
  };
}
