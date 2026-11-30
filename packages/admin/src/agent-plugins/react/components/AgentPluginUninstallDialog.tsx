import { ConfirmDialog, Switch } from '../../../react/kit.js';
import { agentPluginsMessagesEn as m } from '../../messages.en.js';
import type { useAgentPluginsPage } from '../hooks/AgentPluginsPage.hooks.js';

/** Pure dialog view; the page's injected controller owns consent and pending guards. */
export function AgentPluginUninstallDialog({ vm }: { vm: ReturnType<typeof useAgentPluginsPage> }, _optional = {}) {
  const target = vm.uninstall;
  if (!target) return null;
  return <ConfirmDialog open title={target.title} tone="danger" agentMayConfirm={false}
    consequence={m.uninstallConsequence} confirmLabel={m.uninstall} cancelLabel={m.cancel} pending={target.pending}
    onConfirm={vm.confirmUninstall} onCancel={vm.cancelUninstall} errorLabel={m.removalRefused}
    body={<>
      <p>{m.keepMemory}</p>
      <p>{m.versions}: {target.preview.versions.join(', ') || m.noVersion}</p>
      <ul aria-label={m.archiveDigests}>{target.preview.archiveDigests.map(digest => <li key={digest}><code>{digest}</code></li>)}</ul>
      <Switch label={m.deleteMemory} checked={target.deleteMemory} disabled={target.pending} onCheckedChange={vm.setDeleteMemory} />
    </>} />;
}
