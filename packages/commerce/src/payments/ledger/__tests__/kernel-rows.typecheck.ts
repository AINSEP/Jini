import type { ColumnType } from "kysely";
import type {
  PaymentsLedgerDatabase, PaymentsTable, StoredRow, paymentFromRow, paymentToRow,
} from "../../kernel.js";

type Equal<A, B> = [A, B] extends [B, A] ? true : false;
type Assert<T extends true> = T;
type DriverInteger = number | string | bigint;

export type PaymentsKernelRows = [
  Assert<Equal<PaymentsLedgerDatabase["commerce_payments"], PaymentsTable>>,
  Assert<Equal<PaymentsTable["amount_minor"], DriverInteger>>,
  Assert<Equal<Parameters<typeof paymentFromRow>[0], PaymentsTable>>,
  Assert<Equal<ReturnType<typeof paymentToRow>, StoredRow<PaymentsTable>>>,
  Assert<Equal<StoredRow<PaymentsTable>["amount_minor"], number>>,
  Assert<Equal<StoredRow<PaymentsTable>["fee_minor"], number | null>>,
  Assert<Equal<StoredRow<{ amount: ColumnType<string, number, number> }>["amount"], number>>,
];
