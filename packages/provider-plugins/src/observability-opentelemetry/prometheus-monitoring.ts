import type {
  MonitoringAlertAdapter, MonitoringSymptom, MonitoringUptimeAdapter,
} from '@jini-ai/core/contracts/observability-module';

/** Prometheus alert-rule data for the host's configured rule file. */
export interface PrometheusAlertRule {
  readonly alert: string;
  readonly expr: string;
  readonly labels: Readonly<Record<string, string>>;
}

interface RuleWriter<T> {
  put(required: { readonly id: string; readonly value: T }): Promise<void>;
  remove(required: { readonly id: string }): Promise<void>;
}

function validSeconds(value: number): boolean {
  return Number.isSafeInteger(value) && value > 0;
}

/** Translate host-owned rule data for Prometheus. The host commits rule file changes. */
export function createPrometheusAlertAdapter(required: {
  readonly rules: RuleWriter<PrometheusAlertRule>;
  /** Counter spelling after the collector's Prometheus translation. */
  readonly counterName: (required: { readonly symptom: MonitoringSymptom }) => string;
}, _optional: Record<string, never> = {}): MonitoringAlertAdapter {
  const { rules, counterName } = required;
  return {
    async put({ rule }) {
      // Disabled rules are removed from the evaluator and can be re-enabled under the same ID.
      if (!rule.enabled) return rules.remove({ id: rule.id });
      const counter = counterName({ symptom: rule.symptom });
      if (!/^[a-zA-Z_:][a-zA-Z0-9_:]*$/.test(counter)) throw new TypeError('Invalid symptom counter name.');
      if (!validSeconds(rule.windowSeconds) || !Number.isSafeInteger(rule.threshold) || rule.threshold <= 0) {
        throw new TypeError('An alert window and threshold must be positive integers.');
      }
      return rules.put({ id: rule.id, value: {
        alert: 'MonitoringSymptom', expr: `sum(increase(${counter}[${rule.windowSeconds}s])) >= ${rule.threshold}`,
        labels: { rule_id: rule.id, symptom: rule.symptom, destination: rule.destinationRef },
      } });
    },
    remove: ({ id }) => rules.remove({ id }),
  };
}

type RelabelConfig = { readonly source_labels?: readonly string[]; readonly target_label: string; readonly replacement?: string };

/** One Prometheus scrape job for a policy-configured Blackbox Exporter. */
export interface PrometheusUptimeScrape {
  readonly job_name: string;
  readonly metrics_path: '/probe';
  readonly scrape_interval: string;
  readonly scrape_timeout: string;
  readonly params: { readonly module: readonly string[] };
  readonly static_configs: readonly { readonly targets: readonly string[] }[];
  readonly relabel_configs: readonly RelabelConfig[];
}

/** Translate a host-approved uptime check into a Blackbox Exporter scrape job. */
export function createPrometheusUptimeAdapter(required: {
  readonly scrapes: RuleWriter<PrometheusUptimeScrape>;
  readonly exporterAddress: string;
  readonly exporterModule: string;
  /** Uses the host's outbound target admission rules before a URL reaches the prober. */
  readonly assertPublicUrl: (required: { readonly url: string }) => Promise<void>;
}, _optional: Record<string, never> = {}): MonitoringUptimeAdapter {
  const { scrapes, exporterAddress, exporterModule, assertPublicUrl } = required;
  return {
    async put({ check }) {
      // Disabled targets stop being probed as soon as the host applies the updated scrape config.
      if (!check.enabled) return scrapes.remove({ id: check.id });
      if (!validSeconds(check.intervalSeconds) || !validSeconds(check.timeoutSeconds) || check.timeoutSeconds > check.intervalSeconds) {
        throw new TypeError('An uptime check needs a positive timeout no longer than its interval.');
      }
      const url = new URL(check.url);
      assertUptimeHttps(url);
      await assertPublicUrl({ url: url.href });
      return scrapes.put({ id: check.id, value: {
        job_name: `uptime-${check.id}`, metrics_path: '/probe',
        scrape_interval: `${check.intervalSeconds}s`, scrape_timeout: `${check.timeoutSeconds}s`,
        params: { module: [exporterModule] }, static_configs: [{ targets: [url.href] }],
        relabel_configs: [
          { source_labels: ['__address__'], target_label: '__param_target' },
          { source_labels: ['__param_target'], target_label: 'instance' },
          { target_label: '__address__', replacement: exporterAddress },
        ],
      } });
    },
    remove: ({ id }) => scrapes.remove({ id }),
  };
}

function assertUptimeHttps(url: URL): void {
  const hasUserInfo = url.username !== '' || url.password !== '';
  if (url.protocol !== 'https:' || hasUserInfo || url.search || url.hash) {
    throw new TypeError('An uptime target must be HTTPS without user information, a query or a fragment.');
  }
}
