import { Login, type LoginProps } from '@jini-ai/admin/screens/auth/Login';
import { formatUserFacingError } from '@jini-ai/core';
import type { LoginHookProps, useLogin } from '../auth/hooks/use-login.hooks.js';

/** Bind the surviving Admin view to User Management's controller, as a host does. */
export function LoginHostFixture({ port, translate, onLogin, productName, useLoginHook }: LoginHookProps & {
  productName: string; useLoginHook: typeof useLogin;
}) {
  const useBoundLogin: LoginProps['useLoginHook'] = props => {
    const controller = useLoginHook({ ...props, port, translate });
    const failure = controller.error === null ? null : formatUserFacingError({
      message: controller.error, action: 'Try signing in again.', step: 'auth-login', cause: 'The test login port refused the request.',
    });
    return { ...controller, failure };
  };
  return <Login productName={productName} onLogin={onLogin} useLoginHook={useBoundLogin} useAdminLocaleHook={() => 'en'}
    SecretInput={({ id, label, autoComplete, value, onChange }) => <input id={id} aria-label={label} autoComplete={autoComplete} type="password" value={value} onChange={onChange} />}
    ErrorNotice={({ failure, className }) => <div role="alert" className={className}>{failure.message}</div>}
    PasskeySignIn={() => null} OwnerRecoverySignIn={() => null}
    loadCurrentUser={async () => { throw new Error('Unexpected passkey sign-in'); }} />;
}
