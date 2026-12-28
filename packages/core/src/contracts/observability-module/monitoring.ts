/** Fixed symptoms recorded at the operation that owns the outcome. */
export type MonitoringSymptom =
  | 'post.save.failed'
  | 'post.autosave.failed'
  | 'form.submit.failed'
  | 'publish.failed'
  | 'daemon.restart.unexpected'
  | 'daemon.stalled';

/** The owner records one occurrence per failed operation or daemon incident. */
export interface MonitoringSymptomCounter {
  increment(required: { readonly symptom: MonitoringSymptom }): void;
}

/** Host-owned configuration. Adapters translate the same rule into their service's vocabulary. */
export interface MonitoringAlertRule {
  readonly id: string;
  readonly enabled: boolean;
  readonly symptom: MonitoringSymptom;
  /** Positive duration of the rolling lookback window in seconds. */
  readonly windowSeconds: number;
  /** Alert when the count in the window reaches this positive integer. */
  readonly threshold: number;
  /** Host-owned reference to a configured notification destination. */
  readonly destinationRef: string;
}

export interface MonitoringAlertAdapter {
  /** Idempotently apply the rule by its stable ID. Disabled rules must stop sending alerts. */
  put(required: { readonly rule: MonitoringAlertRule }): Promise<void>;
  remove(required: { readonly id: string }): Promise<void>;
}

export interface MonitoringUptimeCheck {
  readonly id: string;
  readonly enabled: boolean;
  /** A host-validated public HTTPS endpoint with no embedded credentials. */
  readonly url: string;
  readonly intervalSeconds: number;
  readonly timeoutSeconds: number;
}

export interface MonitoringUptimeAdapter {
  put(required: { readonly check: MonitoringUptimeCheck }): Promise<void>;
  remove(required: { readonly id: string }): Promise<void>;
}

export interface MonitoringSourceMap {
  /** Release and asset must match the values reported with runtime errors. */
  readonly release: string;
  readonly asset: string;
  readonly content: Uint8Array;
}

export interface MonitoringSourceMapAdapter {
  /** Upload an explicitly selected build artifact for the configured project. */
  upload(required: { readonly sourceMap: MonitoringSourceMap }): Promise<void>;
}
