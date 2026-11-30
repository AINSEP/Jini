import { upsertRecord } from "@jini-ai/core/records";
import type {
  AttributedDomainEvent,
  NewChangeSetRecord,
  OutboxPort,
  ChangeSetItemRecord,
  ChangeSetRecord,
  ChangeSetRepoPort,
  ChangeSetWithItems,
} from "@jini-ai/core/contracts/events";

export class InMemoryChangeSetRepo implements ChangeSetRepoPort {
  private rows: ChangeSetRecord[];
  private itemRows: ChangeSetItemRecord[];
  private readonly outbox: OutboxPort | undefined;

  /** `outbox`, when supplied, is where `insert()`'s optional `event` argument is forwarded
   * (BR-04 — see `change-set.ts`'s file header). Omit it for a repo instance that never receives
   * an `event` on `insert()`. */
  constructor(initialRows: ChangeSetRecord[] = [], initialItems: ChangeSetItemRecord[] = [], outbox?: OutboxPort) {
    this.rows = [...initialRows];
    this.itemRows = [...initialItems];
    this.outbox = outbox;
  }

  async insert(
    { record, items }: { record: NewChangeSetRecord; items: ChangeSetItemRecord[] },
    { event }: { event?: AttributedDomainEvent | undefined } = {},
  ): Promise<void> {
    this.rows.push(record);
    this.itemRows.push(...items);
    try {
      if (event) await this.outbox?.enqueue(event);
    } catch (error) {
      // Undo only this insert: another successful insert may have landed while enqueue awaited.
      this.rows = this.rows.filter(row => row !== record);
      const insertedItems = new Set(items);
      this.itemRows = this.itemRows.filter(item => !insertedItems.has(item));
      throw error;
    }
  }

  /**
   * Hosts compose this with the content repository's transaction so a later inverse or record
   * failure restores both stores. Like the post memory adapter, this snapshots replacement-based
   * writes; callers must serialize work using these stores for the whole boundary. It does not
   * roll back an external outbox or other repositories, which need their own shared boundary.
   */
  async transaction<T>({ work }: { work: () => Promise<T> }, _optional: Record<string, never> = {}): Promise<T> {
    const rowsSnapshot = [...this.rows];
    const itemsSnapshot = [...this.itemRows];
    try {
      return await work();
    } catch (error) {
      this.rows = rowsSnapshot;
      this.itemRows = itemsSnapshot;
      throw error;
    }
  }

  async findById(required: { workspaceId: string; id: string }): Promise<ChangeSetWithItems | null> {
    const changeSet =
      this.rows.find(
        (row) => row.workspaceId === required.workspaceId && row.id === required.id
      ) ?? null;
    if (!changeSet) return null;

    const items = this.itemRows
      .filter((item) => item.changeSetId === changeSet.id)
      .sort((a, b) => a.position - b.position);

    return { changeSet, items };
  }

  async findByIdempotencyKey(required: {
    workspaceId: string;
    idempotencyKey: string;
  }): Promise<ChangeSetRecord | null> {
    return (
      this.rows.find(
        (row) =>
          row.workspaceId === required.workspaceId &&
          row.idempotencyKey === required.idempotencyKey
      ) ?? null
    );
  }

  async listByWorkspace(required: { workspaceId: string }): Promise<ChangeSetRecord[]> {
    return this.rows
      .filter((row) => row.workspaceId === required.workspaceId)
      .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
  }

  async save(record: ChangeSetRecord): Promise<void> {
    upsertRecord({ records: this.rows, record, identity: { id: record.id } });
  }
}
