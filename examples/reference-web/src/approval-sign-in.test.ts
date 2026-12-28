import { APPROVAL_CARD_ANSWER_PATH as SERVER_PATH } from '@jini-ai/server/approval-cards';
import { describe, expect, it } from 'vitest';
import { APPROVAL_CARD_ANSWER_PATH } from './approval-cards.js';
import { createPlaygroundSignIn, PLAYGROUND_OWNER } from './approval-sign-in.js';

const headers = (cookie: string | null) => ({ headers: { get: () => cookie } });

describe('playground approval sign-in', () => {
  it('signs in only the browser that opened the printed link', () => {
    const signIn = createPlaygroundSignIn({ token: 'secret-token' });
    expect(signIn.path).toBe('/api/playground/sign-in?token=secret-token');
    expect(signIn.cookieFor('wrong-token!')).toBeUndefined();
    expect(signIn.cookieFor(undefined)).toBeUndefined();
    const cookie = signIn.cookieFor('secret-token')!;
    expect(cookie).toContain('HttpOnly; SameSite=Strict');
    expect(signIn.resolvePerson(headers(`other=1; ${cookie.split(';')[0]!}`))).toEqual(PLAYGROUND_OWNER);
  });

  it('refuses a request with no session or another one', () => {
    const signIn = createPlaygroundSignIn({ token: 'secret-token' });
    expect(signIn.resolvePerson(headers(null))).toBeUndefined();
    expect(signIn.resolvePerson(headers('jini_playground_session=forged'))).toBeUndefined();
  });

  it('posts answers where the daemon takes them', () => {
    expect(APPROVAL_CARD_ANSWER_PATH).toBe(SERVER_PATH);
  });
});
