export interface AutomaticCleanupSettingsPort {
  readonly enabled: boolean;
  readonly days: number;
  readonly maxDays: number;
  readonly busy?: boolean;
  readonly error?: string;
  save(patch: { enabled?: boolean; days?: number }): void;
}

export function AutomaticCleanupSettings({ port, t }: {
  port: AutomaticCleanupSettingsPort;
  t: (key: string) => string;
}) {
  return <section className="jini-card">
    <h2 className="jini-card-title">{t('Automatic cleanup')}</h2>
    <p className="jini-field-hint">{t('Cleans eligible logs, traces, temporary files, caches and crash dumps.')}</p>
    <form key={port.days} onSubmit={event => {
      event.preventDefault();
      const days = Number(new FormData(event.currentTarget).get('days'));
      if (Number.isSafeInteger(days) && days >= 1 && days <= port.maxDays) port.save({ days });
    }}>
      <fieldset disabled={port.busy}>
        <label><input type="checkbox" checked={port.enabled}
          onChange={event => port.save({ enabled: event.currentTarget.checked })} /> {t('Clean up automatically')}</label>
        <label>{t('Keep for this many days')} <input type="number" name="days" min="1" max={port.maxDays}
          step="1" required defaultValue={port.days} /></label>
        <button type="submit">{t('Save cleanup age')}</button>
      </fieldset>
    </form>
    {port.error && <p role="alert">{port.error}</p>}
  </section>;
}
