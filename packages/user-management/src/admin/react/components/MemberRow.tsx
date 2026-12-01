import { Badge, Button, Menu, Notice, Spinner } from '@jini-ai/ui-kit/react';
import type { AdminMember } from "@jini-ai/core/contracts/site/user-management-react";
import { useMemberRow as useMemberRow_ } from '../hooks/MembersPage.hooks.js';
/** The expanded detail cell: loading wins over an error, and an error over the loaded record. */
function MemberDetail({ v }: { v: ReturnType<typeof useMemberRow_> }) {
  if (v.loading) return <Spinner label="Loading detail…"/>;
  if (v.s.detailError) return <Notice tone="danger">{v.s.detailError}</Notice>;
  if (!v.detail) return null;
  return <dl><dt>ID</dt><dd>{v.detail.id}</dd><dt>Email verified</dt><dd>{v.verified}</dd><dt>Updated</dt><dd>{v.detail.updatedAt}</dd><dt>Version</dt><dd>{v.detail.version}</dd></dl>;
}
export function MemberRow({ member, useMemberRow = useMemberRow_ }: { member: AdminMember; useMemberRow?: typeof useMemberRow_ }) {
  const v = useMemberRow({ member });
  return <><tr><td><Button onPress={v.toggle} attrs={{ 'aria-expanded': v.expanded }}>{member.email}</Button></td><td>{member.name ?? '—'}</td><td><Badge>{member.status}</Badge></td><td>{v.created}</td>
    <td>{v.items.length ? <Menu label={v.menuLabel} items={v.items}/> : null}{v.rs.error ? <Notice tone="danger">{v.rs.error}</Notice> : null}{v.rs.notice ? <Notice>{v.rs.notice}</Notice> : null}</td></tr>
    {v.expanded ? <tr><td colSpan={5}><MemberDetail v={v}/></td></tr> : null}</>;
}
