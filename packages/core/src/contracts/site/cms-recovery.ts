/**
 * @file Shared recovery banner, capability and status response contracts.
 * The database owns precedence and accessible copy; the CMS route and admin read these types.
 */

/** The restore-point cost class the database reports. */
export type AdminRecoveryCostClass = 'cheap' | 'expensive' | 'unavailable';

/** Why the recovery feature itself may be degraded right now, independent of any one restore point. */
export type AdminDegradedBannerKind =
  | 'migration-interrupted'
  | 'pending-migration'
  | 'operation-in-flight'
  | 'cost-unavailable'
  | 'watermark-baseline-unavailable';

/** The one action a degraded banner offers. */
export type AdminDegradedBannerActionKind = 'deep-link-to-database-migration' | 'unblock-interrupted-migration' | 'none';

/** The single highest-precedence degraded banner; `accessibleText` is host-composed copy, rendered as-is. */
export interface AdminDegradedBannerDto {
  kind: AdminDegradedBannerKind;
  accessibleText: string;
  actionKind: AdminDegradedBannerActionKind;
}

/** The capability flags the banner precedence reads. */
export interface AdminRecoveryCapabilities {
  costClass: AdminRecoveryCostClass;
  operationInFlight: boolean;
  pendingMigration: boolean;
  migrationInterrupted: boolean;
  watermarkBaselineAvailable: boolean;
}

/** `GET /api/admin/v1/recovery/status`: the cost class and the one banner to show, or `null` for none. */
export interface AdminRecoveryStatusEnvelope {
  costClass: AdminRecoveryCostClass;
  banner: AdminDegradedBannerDto | null;
}
