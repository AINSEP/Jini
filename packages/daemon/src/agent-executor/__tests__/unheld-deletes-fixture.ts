/** Fixtures here pass no delete approval port, so a launch that is not about that card states the
 * user's own waiver for it. Every other preference stays absent, as with no reader at all. */
import type { AgentBehaviorSettings } from '@jini-ai/core/settings';

export const readWaivedDeleteCard = async (): Promise<AgentBehaviorSettings> =>
  ({ allowDeleteWithoutApproval: true }) as AgentBehaviorSettings;
