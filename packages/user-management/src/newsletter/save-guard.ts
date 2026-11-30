import { NewsletterConflictError } from "./errors.js";
import type { NewsletterListRow, SubscriptionRow } from "./types.js";

type SaveState = Pick<NewsletterListRow | SubscriptionRow, "status" | "updatedAt">;

export interface NewsletterSaveOptions<Row extends SaveState> {
  /** A fresh read authorizes a state transition only while its status and timestamp still match. */
  expected?: Pick<Row, "status" | "updatedAt">;
}

/** Blind saves must not undo an archive or suppression. Explicit fresh snapshots still allow
 * deliberate re-subscription; ordering timestamps alone cannot distinguish these transitions. */
export function newsletterSaveGuard({ row, options }: {
  row: SaveState; options: NewsletterSaveOptions<SaveState>;
}): { statuses: SaveState["status"][]; updatedAt?: string } {
  if (options.expected) return { statuses: [options.expected.status], updatedAt: options.expected.updatedAt };
  if (row.status === "active" || row.status === "pending") return { statuses: [row.status] };
  if (row.status === "subscribed") return { statuses: ["pending", "subscribed"] };
  return { statuses: ["active", "archived", "pending", "subscribed", "unsubscribed", "bounced", "complained"] };
}

export function newsletterSaveConflict({ row, entity }: {
  row: { id: string }; entity: "list" | "subscription";
}): NewsletterConflictError {
  // These tables have no numeric version. Keep the existing conflict ABI's inert placeholders.
  return new NewsletterConflictError({ message: "The saved state changed. Read it again before saving.",
    entity, id: row.id, expectedVersion: 0, actualVersion: 0 });
}

export function assertNewsletterSave({ row, current, options, entity }: {
  row: SaveState & { id: string }; current: SaveState | undefined;
  options: NewsletterSaveOptions<SaveState>; entity: "list" | "subscription";
}): void {
  const guard = newsletterSaveGuard({ row, options });
  if (!current && !options.expected) return;
  if (!current || !guard.statuses.includes(current.status) ||
    (guard.updatedAt !== undefined && current.updatedAt !== guard.updatedAt)) {
    throw newsletterSaveConflict({ row, entity });
  }
}
