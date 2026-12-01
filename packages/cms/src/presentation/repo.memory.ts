import { upsertRecord } from "@jini-ai/core/records";
import type { PresentationSettingsRecord, PresentationSettingsRepoPort } from "./presentation.js";

export class InMemoryPresentationSettingsRepo implements PresentationSettingsRepoPort {
  private rows: PresentationSettingsRecord[];

  constructor(requiredArgs: Record<string, never>, optionalArgs: { initialRows?: PresentationSettingsRecord[] } = {}) {
    const { initialRows = [] } = optionalArgs;
    this.rows = [...initialRows];
  }

  async findByWorkspaceId({ workspaceId }: { workspaceId: string }): Promise<PresentationSettingsRecord | null> {
    return this.rows.find((row) => row.workspaceId === workspaceId) ?? null;
  }

  async save(record: PresentationSettingsRecord): Promise<void> {
    upsertRecord({ records: this.rows, record, identity: { workspaceId: record.workspaceId } });
  }

  async listAll(): Promise<PresentationSettingsRecord[]> {
    return [...this.rows];
  }
}
