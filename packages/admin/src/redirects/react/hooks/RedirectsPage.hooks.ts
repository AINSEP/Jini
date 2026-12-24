import { createElement } from 'react';
import { TruncatedTableValue } from '../../../react/components/truncated-table-value.js';
import { RowMenu } from '../../../react/components/RowMenu/RowMenu.js';
import type { AdminRedirect } from '../../../core/ports/redirects.js';
import { redirectRowMenuItems } from '../../rules.js';
import { HitCountCell } from '../components/HitCountCell.js';
import { useRedirectsOptions } from './RedirectsOptions.hooks.js';
import { useWiredRedirects } from './wired.hooks.js';
/** Table projections stay outside TSX; DOM/class/handle identities remain the original ones. */
export function useRedirectsPage(
  { useRedirectsHook = useWiredRedirects }: { useRedirectsHook?: typeof useWiredRedirects }, _optional = {},
) {
  const state = useRedirectsHook();
  const { renderMessage, headerActions } = useRedirectsOptions();
  const { t, onToggleStatus, onRequestDelete, rowMenuHandles, pendingDelete } = state;
  const columns = [
    { key: 'from', header: t('From'), minWidth: '11rem', cell: (rule: AdminRedirect) => createElement(TruncatedTableValue, { value: rule.fromPattern }) },
    { key: 'to', header: t('To'), minWidth: '11rem', cell: (rule: AdminRedirect) => createElement(TruncatedTableValue, { value: rule.toTarget }) },
    { key: 'type', header: t('Type'), minWidth: '7rem', cell: (rule: AdminRedirect) => t(rule.matchType, { serverLabel: rule.matchType }) },
    { key: 'code', header: t('Code'), minWidth: '4.5rem', cell: (rule: AdminRedirect) => rule.statusCode },
    { key: 'source', header: t('Source'), minWidth: '6rem', cell: (rule: AdminRedirect) => t(rule.source, { serverLabel: rule.source }) },
    // The host's shared serverLabel owns enum localization, including unknown-value passthrough.
    { key: 'status', header: t('Status'), minWidth: '6rem', cell: (rule: AdminRedirect) => createElement('span', { className: `status status-${rule.status}` }, t(rule.status, { serverLabel: rule.status })) },
    { key: 'hits', header: t('Hits'), minWidth: '4rem', cell: (rule: AdminRedirect, index: number) => createElement(HitCountCell, { t, redirectId: rule.id, fromPattern: rule.fromPattern, ...(rowMenuHandles[index] ? { agentHandleBase: rowMenuHandles[index] } : {}) }) },
    { key: 'actions', header: t('More'), minWidth: '4rem', cell: (rule: AdminRedirect, index: number) => createElement(RowMenu, {
      triggerLabel: t('Actions for redirect rule from "{fromPattern}"', { fromPattern: rule.fromPattern }),
      agentHandle: `${rowMenuHandles[index]}-menu`,
      items: redirectRowMenuItems({ rule, handlers: { onToggleStatus, onRequestDelete } }, { t }),
    }) },
  ];
  return { ...state, columns, headerActions, cancelDelete: () => state.setPendingDelete(null),
    deleteBody: pendingDelete ? renderMessage({ key: 'deleteRedirectBody', vars: { fromPattern: pendingDelete.fromPattern } }) : null };
}
