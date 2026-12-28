import { RosterLoadFailure } from "../RosterLoadFailure.js";
import { MemberInvitation } from "../../shared/MemberInvitation.js";
import { RowMenu, ConfirmDialog } from "../kit.js";
import { agentHandle, buildAgentListHandles } from "@jini-ai/core/agent-handles";
import type { AdminMember } from "@jini-ai/core/contracts/site/user-management-react";
import { describeMembersError, memberRowMenuItems, type RowActionState } from "./rules.js";
import type { MembersController, MembersDependencies, MembersOptions } from "./hooks/use-members.hooks.js";
import type { ReactNode } from "react";

import { formatTimestamp, type Translate } from '@jini-ai/core/text';
/**
 * @file Admin "Members" screen — markup only.
 *
 * State and API calls live in `hooks/use-members.hooks.ts`; the row-menu logic, per-row action
 * state shape, and the server-error-message override live in `rules.ts`. What stays here is what
 * actually renders: the table and the confirm dialog.
 *
 * Mirrors `features/posts/Posts.tsx`'s fetch/loading/error/table shape. Adds the
 * three row-level actions this remediation wires up (T039): disable, resend
 * sign-in link, and a click-to-expand detail panel — all calling the 3
 * already-existing, already-unused the host admin API client client methods
 * (`disableMember`, `requestMemberMagicLink`, `getMember`). No new backend
 * contract needed. The list arrives one page at a time; "Load more" reads the next one.
 *
 * Per-row in-flight state disables only the clicked control (not the whole
 * table), and errors surface via the existing `notice error` convention
 * (inline per row for actions; a full-width banner for the initial load).
 * Stays a single flat file, matching every other admin section's convention.
 */
export interface MembersProps extends MembersDependencies, MembersOptions {
  /** The host binds the members controller (the package's `useMembers`, or its own); the screen
   *  has no default hook and never imports one. */
  useMembersHook: (required: MembersDependencies, optional?: MembersOptions) => MembersController;
  /** Hosts with read-only roster access can hide the invitation action. */
  canInvite?: boolean;
  /** Host terminology is copy, not a second members lifecycle. */
  description?: string | undefined;
  emptyDescription?: string | undefined;
  renderServerLabel?: ((required: { value: string }) => ReactNode) | undefined;
}

interface MemberDetailPanelProps {
  memberId: string;
  detailLoadingId: string | null;
  detailError: string | null;
  detail: AdminMember | undefined;
  t: Translate;
}

/** The expanded row's detail panel — one of "loading" / "error" / the fetched fields / nothing
 *  yet, extracted out of `MemberRow` so its three-way branch isn't counted in `MemberRow`'s own
 *  scope. Same "the panel, not the row, was the actual size" split `Users.tsx`'s
 *  `UserRow` -> `UserManagePanel` and `Roles.tsx`'s `PolicyRow` -> `PolicyRowActions` already use. */
function MemberDetailPanel({ memberId, detailLoadingId, detailError, detail, t }: MemberDetailPanelProps) {
  if (detailLoadingId === memberId) return <div className="notice">{t("Loading detail…")}</div>;
  if (detailError) return <div className="notice error">{detailError}</div>;
  if (!detail) return null;
  return (
    <dl className="member-detail">
      <dt>{t("ID")}</dt>
      <dd>{detail.id}</dd>
      <dt>{t("Email verified")}</dt>
      <dd>{detail.emailVerifiedAt ?? t("not verified")}</dd>
      <dt>{t("Updated")}</dt>
      <dd>{detail.updatedAt}</dd>
      <dt>{t("Version")}</dt>
      <dd>{detail.version}</dd>
    </dl>
  );
}

interface MemberRowProps {
  member: AdminMember;
  rowState: RowActionState;
  isExpanded: boolean;
  detail: AdminMember | undefined;
  controller: Pick<MembersController, 'detailError' | 'detailLoadingId' | 'onToggleDetail' |
    'onResendSignInLink' | 'setConfirmingDisable' | 't' | 'translate'>;
  /** This row's own distinct handle base — computed once, across every rendered row, by `Members`
   *  (via `buildAgentListHandles`); see `Users.tsx`'s `UserRowProps.agentBase` for why a
   *  per-instance uniqueness search does not work here. */
  agentBase: string;
  renderServerLabel?: MembersProps["renderServerLabel"];
}

/** One member's row plus its optional expanded detail row — extracted from `Members`'s
 *  `.map()` body verbatim, same convention `Users.tsx`'s `UserRow`/`Roles.tsx`'s `PolicyRow` use.
 *  `key` lives on the `<MemberRow>` element at the call site. */
function MemberRow({ member, rowState, isExpanded, detail, controller, agentBase, renderServerLabel }: MemberRowProps) {
  const { detailError, detailLoadingId, onToggleDetail, onResendSignInLink, setConfirmingDisable, t, translate } = controller;
  return (
    <>
      <tr>
        <td>
          <button
            type="button"
            className="link-button"
            onClick={() => void onToggleDetail(member)}
            aria-expanded={isExpanded}
            {...agentHandle({ handle: `${agentBase}-toggle-detail` }, { role: "button", label: `Expand or collapse ${member.email}'s detail panel` })}
          >
            {member.email}
          </button>
        </td>
        <td>{member.name ?? "—"}</td>
        <td>
          <span className={`status status-${member.status}`}>{renderServerLabel?.({ value: member.status }) ?? t(member.status)}</span>
        </td>
        <td>{formatTimestamp({ iso: member.createdAt })}</td>
        <td>
          <RowMenu
            triggerLabel={`${t("Actions for member")} "${member.email}"`}
            agentHandle={`${agentBase}-menu`}
            items={memberRowMenuItems({ member, rs: rowState, handlers: {
              onResendSignInLink: (m) => void onResendSignInLink(m),
              onRequestDisable: setConfirmingDisable,
            }, translate })}
          />
          {rowState.error ? (
            <div className="notice error" role="alert">
              {rowState.error}
            </div>
          ) : null}
          {rowState.notice ? <div className="notice">{rowState.notice}</div> : null}
        </td>
      </tr>
      {isExpanded ? (
        <tr>
          <td colSpan={5}>
            <MemberDetailPanel memberId={member.id} detailLoadingId={detailLoadingId}
              detailError={detailError} detail={detail} t={t} />
          </td>
        </tr>
      ) : null}
    </>
  );
}

function renderMembersHeader({ t, description }: { t: Translate; description: string }) {
  return (
      <div className="page-header">
        <div className="page-header-text">
          <p className="page-kicker">{t("People")}</p>
          <h1 className="page-title">{t("Members")}</h1>
          <p className="page-description">
            {t(description)}
          </p>
        </div>
      </div>
  );
}

interface MembersRosterProps {
  controller: MembersController;
  members: AdminMember[];
  memberMenuBases: ReturnType<typeof buildAgentListHandles>;
  renderServerLabel: MembersProps['renderServerLabel'];
}

function renderMembersTable({ controller, members, memberMenuBases, renderServerLabel }: MembersRosterProps) {
  const { stateFor, expandedId, detailById, t } = controller;
  return (
      <div className="table-scroll">
      <table className="list-table">
        <thead>
          <tr>
            <th>{t("Email")}</th>
            <th>{t("Name")}</th>
            <th>{t("Status")}</th>
            <th>{t("Created")}</th>
            <th>{t("Actions")}</th>
          </tr>
        </thead>
        <tbody>
          {members.map((member, index) => (
            <MemberRow
              key={member.id}
              member={member}
              rowState={stateFor({ id: member.id })}
              isExpanded={expandedId === member.id}
              detail={detailById[member.id]}
              controller={controller}
              agentBase={memberMenuBases[index]!}
              renderServerLabel={renderServerLabel}
            />
          ))}
        </tbody>
      </table>
      </div>
  );
}

function renderMembersRoster({ controller, members, memberMenuBases, emptyDescription, renderServerLabel }: MembersRosterProps & { emptyDescription: string }) {
  const { t } = controller;
  return (
    members.length === 0 ? (
        <div className="card">
          <div className="empty-state">
            <p>{t("No members yet.")}</p>
            <p className="page-description">{t(emptyDescription)}</p>
          </div>
        </div>
      ) : renderMembersTable({ controller, members, memberMenuBases, renderServerLabel })
  );
}

function renderMembersPager({ hasMore, loadingMore, loadMoreError, loadMore, t }: Pick<MembersController, 't' | 'hasMore' | 'loadingMore' | 'loadMoreError' | 'loadMore'>) {
  if (!hasMore || !loadMore) return null;
  return (
    <>
      {loadMoreError ? <div className="notice error" role="alert">{loadMoreError}</div> : null}
      <button
        type="button"
        className="btn-secondary"
        onClick={() => void loadMore()}
        disabled={loadingMore}
        {...agentHandle({ handle: "members-load-more" }, { role: "button", label: "Load more members" })}
      >
        {t("Load more")}
      </button>
    </>
  );
}

function renderMemberDisableDialog({ t, confirmingDisable, stateFor, confirmDisable, setConfirmingDisable }: Pick<MembersController, 't' | 'confirmingDisable' | 'stateFor' | 'confirmDisable' | 'setConfirmingDisable'>) {
  return (
      <ConfirmDialog
        cancelLabel={t("Cancel")}
        open={confirmingDisable !== null}
        agentHandle="members-disable"
        title={t("Disable this member?")}
        body={
          confirmingDisable ? (
            <p>
              {t("Disable")} &quot;{confirmingDisable.email}&quot;? {t("They will no longer be able to sign in.")}
            </p>
          ) : null
        }
        confirmLabel={t("Disable")}
        tone="warning"
        pending={confirmingDisable !== null && stateFor({ id: confirmingDisable.id }).disabling}
        onConfirm={confirmDisable}
        onCancel={() => setConfirmingDisable(null)}
      />
  );
}

export function Members(props: MembersProps) {
  const { port, translate: injectedTranslate, queryScope, refresh,
    description = "People who have registered an account — review status, resend a sign-in link, or disable access.",
    emptyDescription = "Registered members will show up here.", renderServerLabel } = props;
  const controller = props.useMembersHook({ port, translate: injectedTranslate, ...(queryScope === undefined ? {} : { queryScope }) }, { refresh });
  const { members, error, t } = controller;

  if (error) return <RosterLoadFailure title={t("Members")} detail={error} retry={controller.listRetry} t={t} />;
  if (!members) return <div className="notice">{t("Loading members…")}</div>;

  // Member ids are stable and unique, so they disambiguate one row's menu from another's — same
  // reasoning as every other list on this workstream.
  const memberMenuBases = buildAgentListHandles({ prefix: "members-row", ids: members.map((member) => member.id) });

  return (
    <div className="page">
      {renderMembersHeader({ t, description })}
      {props.canInvite === false ? null : <MemberInvitation key={queryScope} send={input => port.requestMemberMagicLink(input)}
        describeError={input => describeMembersError({ ...input, translate: t })} t={t} />}
      {renderMembersRoster({ controller, members, memberMenuBases, emptyDescription, renderServerLabel })}
      {renderMembersPager(controller)}
      {renderMemberDisableDialog(controller)}
    </div>
  );
}
