import { RosterLoadFailure } from "../RosterLoadFailure.js";
import { useEffect, useId, useRef, type Dispatch, type Ref, type SetStateAction } from "react";
import type { AdminPolicy, AdminRole } from "@jini-ai/core/contracts/site/user-management-react";
import { InfoTip, SecretInput } from "../kit.js";
import { agentHandle } from "@jini-ai/core/agent-handles";

import { MAX_PASSWORD_LENGTH, MIN_PASSWORD_LENGTH } from "../../core/password-policy.js";
import { UsersTable, type UserManageController } from "./UsersTable.js";
import { UsersDialogs } from "./UsersDialogs.js";
import { useUsers, type UsersController, type UsersDependencies, type UsersOptions } from "./hooks/use-users.hooks.js";
import type { ReactNode } from "react";

import { interpolate, type Translate } from '@jini-ai/core/text';
/** The Users screen composes the shared roster and dialogs; hooks own state and account rules. */
/**
 * What a host-supplied `useUsersHook` is called with: `useUsers`' own inputs, except that `translate`
 * may be absent. `Users` reads its copy from the controller the hook returns (`controller.translate`),
 * never from this prop, so a host hook that builds its own controller has no use for it.
 */
export type UsersHookDependencies = Omit<UsersDependencies, "translate"> & { translate?: Translate | undefined };
/** A host replacement for {@link useUsers} that does not need `translate` (see {@link UsersHookDependencies}). */
export type UsersHook = (dependencies: UsersHookDependencies, options?: UsersOptions) => UsersController;

/** Every `Users` prop except the hook/`translate` pair (see {@link UsersProps}). */
export interface UsersBaseProps extends Omit<UsersDependencies, "translate">, UsersOptions {
  /** The host owns localization of protocol status/role labels. */
  renderServerLabel?: ((required: { value: string }) => ReactNode) | undefined;
}

/**
 * `translate` is only ever forwarded to the hook, so it is required exactly when the default
 * {@link useUsers} (or a hook typed like it) runs, and optional when the host supplies a
 * {@link UsersHook} that does not read it — instead of a dead `translate={key => key}` stub.
 */
export type UsersProps = UsersBaseProps & (
  | { useUsersHook?: typeof useUsers | undefined; translate: Translate }
  | { useUsersHook: UsersHook; translate?: Translate | undefined }
);

type NewUserFormController = Pick<UsersController,
  'username' | 'setUsername' | 'email' | 'setEmail' | 'password' | 'setPassword' |
  'saving' | 'formError' | 'onCreate' | 'setFormOpen' | 't'>;

const fieldLayout = { display: "grid", gap: "var(--jini-admin-space-1, 0.25rem)", minWidth: 0 } as const;
const fieldWidth = { width: "100%", minWidth: 0, boxSizing: "border-box" } as const;

/** The "New user" form owns the field layout and both form actions. */
function NewUserForm({ controller }: { controller: NewUserFormController }) {
  const { username, setUsername, email, setEmail, password, setPassword, formError, onCreate, t } = controller;
  const passwordInputId = useId();
  return (
    <form onSubmit={onCreate} className="notice integrations-form form-measure"
      style={{ display: "grid", rowGap: "var(--jini-admin-space-4, 1rem)" }}>
      {formError ? <span className="save-error">{formError}</span> : null}
      <label style={fieldLayout}>
        {t("Username")}
        <input style={fieldWidth} value={username} onChange={(e) => setUsername(e.target.value)} required autoFocus
          {...agentHandle({ handle: "users-new-username" }, { role: "field", label: "The new user's username" })}
        />
      </label>
      <label style={fieldLayout}>
        {t("Email (optional)")}
        <input style={fieldWidth} type="email" value={email} onChange={(e) => setEmail(e.target.value)}
          {...agentHandle({ handle: "users-new-email" }, { role: "field", label: "The new user's email address" })}
        />
      </label>
      {/* A sibling label keeps the eye toggle's "Show password" name out of the input's own
          accessible name, and keeps the interactive toggle outside the label. */}
      <div style={fieldLayout}>
        <label htmlFor={passwordInputId}>{t("Password")}</label>
        {/* Chrome ignores `off` on credential fields; `new-password` prevents filling the
            signed-in admin's saved credentials into a different user's account. */}
        <SecretInput
          style={fieldWidth} label={t("Password")} toggleLabels={{ show: t("Show password"), hide: t("Hide password") }}
          id={passwordInputId} autoComplete="new-password" aria-describedby={`${passwordInputId}-hint`}
          value={password} onChange={(e) => setPassword(e.target.value)} required minLength={MIN_PASSWORD_LENGTH}
          {...agentHandle({ handle: "users-new-password" }, {
            role: "field", label: "The new user's password — a credential field, so only a human can fill it",
          })}
        />
        <p className="field-hint" id={`${passwordInputId}-hint`}>
          {interpolate({
            template: t("Use {min}–{max} characters."),
            vars: { min: String(MIN_PASSWORD_LENGTH), max: String(MAX_PASSWORD_LENGTH) },
          })}
        </p>
      </div>
      <NewUserFormActions controller={controller} />
    </form>
  );
}

function NewUserFormActions({ controller }: { controller: Pick<NewUserFormController, 'saving' | 'setFormOpen' | 't'> }) {
  const { saving, setFormOpen, t } = controller;
  return (
    <div className="editor-actions" style={{ display: "flex", flexWrap: "wrap", gap: "var(--jini-admin-space-2, 0.5rem)" }}>
      <button type="submit" disabled={saving}
        {...agentHandle({ handle: "users-new-submit" }, { role: "button", label: "Create this operator account" })}
      >
        {saving ? t("Creating…") : t("Create user")}
      </button>
      <NewUserToggle formOpen setFormOpen={setFormOpen} t={t} />
    </div>
  );
}

interface UsersPageHeaderProps {
  formOpen: boolean;
  setFormOpen: Dispatch<SetStateAction<boolean>>;
  t: (key: string) => string;
}

function NewUserToggle({ formOpen, setFormOpen, t, buttonRef }: UsersPageHeaderProps & { buttonRef?: Ref<HTMLButtonElement> }) {
  /* Same toggle button throughout — reads "New user" (the page's one primary action) when
     closed, "Cancel" (a dismiss, not a create) once the form is open, so the tone follows
     the label instead of a second button competing with the form's own "Create user". */
  return (
    <button
      type="button"
      ref={buttonRef}
      className={formOpen ? "btn-secondary" : undefined}
      onClick={() => setFormOpen((v) => !v)}
      {...agentHandle({ handle: "users-new-toggle" }, { role: "button", label: "Open or close the new-user form" })}
    >
      {formOpen ? t("Cancel") : t("New user")}
    </button>
  );
}

/** The page title plus the "New user"/"Cancel" toggle button — extracted from `Users` verbatim so
 *  its two `formOpen` ternaries (class, label) count against this function, not `Users`'. */
function UsersPageHeader({ formOpen, setFormOpen, t }: UsersPageHeaderProps) {
  const openButton = useRef<HTMLButtonElement>(null);
  const wasOpen = useRef(formOpen);
  useEffect(() => {
    // Closing removes the focused form control. Give focus back to the button that opened it.
    if (wasOpen.current && !formOpen) openButton.current?.focus();
    wasOpen.current = formOpen;
  }, [formOpen]);
  return (
    <div
      className="page-header"
      {...agentHandle({ handle: "users-header" }, { role: "region", label: "Users header — page title and the New user button" })}
    >
      <div className="page-header-text">
        <p className="page-kicker">{t("People")}</p>
        <h1 className="page-title">
          {t("Users")}
          {/* Owner ask (2026-09-24): there's no "forgot password" self-service flow yet, so a
              locked-out user relies on an admin resetting their password from this page (see
              `UserRow`'s `RowMenu` — Reset password lives there, not as a standalone header
              button, which is why this sits on the page title instead of "next to" that action).
              Reset behavior itself is unchanged. Reuses the shared `InfoTip` — already this app's
              "ⓘ opens an explanation, keyboard-/focus-reachable, Escape closes without losing
              focus" convention (see `ThemePagesTab.tsx`'s locked-row usage) — rather than a new
              bespoke popover. */}
          <InfoTip
            label={t(
              "No 'forgot password' email yet. If someone is locked out, the owner can reset their password here.",
            )}
            agentHandle="users-reset-password-info"
          />
        </h1>
        <p className="page-description">
          {t("Operator accounts with access to this admin — assign roles and policies, or disable access.")}
        </p>
      </div>
      <div className="page-actions">
        {formOpen ? null : <NewUserToggle formOpen={false} setFormOpen={setFormOpen} t={t} buttonRef={openButton} />}
      </div>
    </div>
  );
}

interface UsersNoticesProps {
  toggleError: string | null;
  notice: string | null;
}

/** The Disable/Enable-toggle error banner and the reset-password success notice — extracted from
 *  `Users` verbatim. `Users` was still cyc 10 (over the tightened <=9/<=9 bar) with these two
 *  independent ternaries inline; moving them out is the same "extract to a top-level function"
 *  rule the rest of this pass follows. */
function UsersNotices({ toggleError, notice }: UsersNoticesProps) {
  return (
    <>
      {toggleError ? <div className="notice error">{toggleError}</div> : null}
      {notice ? <div className="notice">{notice}</div> : null}
    </>
  );
}

/** Assembles the expanded "Manage" panel's {@link UserManageController} from the screen-wide
 *  controller — extracted from `Users`' JSX in the complexity-ceiling pass (lot L182a) so its two
 *  `canGrant` ternaries count against this function, not `Users`. `roles`/`policies` are the
 *  already-loaded (non-null) lists `Users` narrowed before rendering the table. Without `canGrant`
 *  both grants are `null`, so the panel renders no grant controls. */
function userManageController({ controller, roles, policies }: {
  controller: UsersController; roles: AdminRole[]; policies: AdminPolicy[];
}): UserManageController {
  const { canGrant } = controller;
  return {
    error: controller.grantError,
    saving: controller.grantSaving,
    email: { value: controller.editEmail, set: controller.setEditEmail, saving: controller.emailSaving, save: controller.onSaveEmail },
    roleGrant: canGrant
      ? { options: roles, pendingId: controller.pendingRoleId, setPendingId: controller.setPendingRoleId, submit: controller.onAssignRole }
      : null,
    policyGrant: canGrant
      ? { options: policies, pendingId: controller.pendingPolicyId, setPendingId: controller.setPendingPolicyId, submit: controller.onAttachPolicy }
      : null,
  };
}

export function Users({ useUsersHook = useUsers, port, translate: injectedTranslate, queryScope,
  openOwnPasswordReset, onOwnPasswordResetClosed, passwordResetNotice, renderServerLabel }: UsersProps) {
  // Widening `useUsers` to `UsersHook` is sound only through the `UsersProps` union: whenever
  // `useUsersHook` is omitted or typed as `useUsers`, `translate` is required, so the default hook
  // never runs without it. TypeScript cannot correlate the two destructured props itself.
  const controller = (useUsersHook as UsersHook)({ port, translate: injectedTranslate, queryScope }, {
    openOwnPasswordReset, onOwnPasswordResetClosed, passwordResetNotice,
  });
  return <UsersContent controller={controller} renderServerLabel={renderServerLabel} />;
}

function UsersContent({ controller, renderServerLabel }: {
  controller: UsersController; renderServerLabel: UsersBaseProps['renderServerLabel'];
}) {
  const { users, roles, policies, canGrant, error, formOpen, setFormOpen, toggleError, notice, t, translate } = controller;
  if (error) return <RosterLoadFailure title={t("Users")} detail={error} retry={controller.listRetry} t={t} />;
  if (!users || !roles || !policies) return <div className="notice">{t("Loading users…")}</div>;
  return (
    <div className="page">
      <UsersPageHeader formOpen={formOpen} setFormOpen={setFormOpen} t={t} />
      {formOpen ? <NewUserForm controller={controller} /> : null}
      <UsersNotices toggleError={toggleError} notice={notice} />
      <UsersTable
        users={users} ownPrincipalId={controller.ownProfile?.principalId}
        roles={roles} policies={policies} showGrants={canGrant}
        actions={{
          expandedId: controller.expandedId,
          toggleExpanded: controller.toggleExpanded,
          savingId: controller.toggleSavingId,
          requestDisable: controller.requestDisable,
          toggleStatus: controller.onToggleStatus,
          openResetPassword: controller.openResetPassword,
          renameUserHandler: controller.renameUserHandler,
          canDelete: controller.canManageUserTrash,
          rowCapabilities: controller.rowCapabilities,
          requestDelete: controller.requestDelete,
        }}
        manage={userManageController({ controller, roles, policies })}
        t={t} translate={translate} renderServerLabel={renderServerLabel}
      />
      <UsersDialogs controller={controller} />
    </div>
  );
}
