import type { ComputerLoginInput, LoginTarget } from './contracts.js';
import type { ComputerSession } from './session-state.js';

export type LoginFillHost = {
  session: () => ComputerSession | undefined;
  enabled: () => boolean;
  /** True while an operation or another sign-in fill is running. */
  busy: () => boolean;
  setFilling: (filling: boolean) => void;
  armIdleStop: () => void;
  stop: (notice: string) => void;
};

/**
 * A destination for stored credentials in a granted window. Operations are locked out while it fills, and
 * control ends afterwards, so the model never reads a window that just received a secret.
 */
export async function computerLoginTarget(host: LoginFillHost, input: ComputerLoginInput, signal: AbortSignal): Promise<LoginTarget | undefined> {
  const session = host.session();
  if (!host.enabled() || !session?.apps.has(input.app) || host.busy()) return;
  const destination = await session.driver.loginTarget?.(input, AbortSignal.any([session.controller.signal, signal]));
  if (!destination) return;
  return { origin: destination.origin, fill: async (credentials, lifetime) => {
    if (host.session() !== session || !host.enabled() || host.busy()) return { status: 'unavailable' };
    host.setFilling(true);
    host.armIdleStop();
    try { return await destination.fill(credentials, AbortSignal.any([session.controller.signal, lifetime])); }
    finally {
      host.setFilling(false);
      if (host.session() === session) host.stop('Website login entry finished. Continue in the browser.');
    }
  } };
}
