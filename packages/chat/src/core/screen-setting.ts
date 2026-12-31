export interface ScreenSettingStorage {
  read(): boolean | undefined;
  write(enabled: boolean): void;
}

export function createScreenPreference({ storage, defaultEnabled = false }: {
  storage: ScreenSettingStorage;
  defaultEnabled?: boolean;
}) {
  return {
    read: () => ({ enabled: storage.read() ?? defaultEnabled }),
    write: (enabled: boolean) => storage.write(enabled),
  };
}
