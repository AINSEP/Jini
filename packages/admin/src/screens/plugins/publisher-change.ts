import type { PluginPublisherChange } from '@jini-ai/core/contracts/site/host-node';
import { interpolate, type Translate } from '@jini-ai/core/text';

export function publisherChangeNotice(change: PluginPublisherChange | undefined, t: Translate): string | null {
  if (change === undefined) return null;
  return interpolate({
    template: t('The plugin publisher changed from {previousPublisher} to {newPublisher}.'),
    vars: { previousPublisher: change.previousPublisher, newPublisher: change.newPublisher },
  });
}
