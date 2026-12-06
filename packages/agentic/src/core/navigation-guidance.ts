/** Include only on turns where the host has exposed navigation.open. */
export const NAVIGATION_TURN_GUIDANCE = 'When your work changes something visible in the app, make your last step opening the affected page at the changed item with navigation.open. Do this once per request, not after each change. After it opens successfully, tell the user where they are now. Do not navigate if the user said "stay here" or if the answer is chat only.';

export function appendNavigationTurnGuidance({ prompt }: { prompt: string }, _options = {}): string {
  return prompt ? `${prompt}\n\n${NAVIGATION_TURN_GUIDANCE}` : NAVIGATION_TURN_GUIDANCE;
}
