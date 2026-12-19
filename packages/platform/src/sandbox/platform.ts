import { SandboxUnavailable, type Sandbox } from './contracts.js';
import { linuxSandbox, type LinuxSandboxOptions } from './linux.js';
import { macSandbox, type MacSandboxOptions } from './macos.js';

export type PlatformSandboxOptions = MacSandboxOptions & LinuxSandboxOptions & { platform?: NodeJS.Platform };

/** Select the native sandbox. Unsupported platforms fail closed. */
export function platformSandbox(options: PlatformSandboxOptions = {}): Sandbox {
  const platform = options.platform ?? process.platform;
  if (platform === 'darwin') return macSandbox(options);
  if (platform === 'linux') return linuxSandbox(options);
  const unavailable = async (): Promise<never> => {
    throw new SandboxUnavailable((options.label ?? 'The program') + ' requires an OS sandbox, which is unavailable on this platform.');
  };
  return { ready: unavailable, wrap: unavailable, refusal: () => undefined };
}

/** Explicitly opt out of OS isolation on a trusted host. */
export function unconfined(): Sandbox {
  return { wrap: async launch => launch, refusal: () => undefined };
}
