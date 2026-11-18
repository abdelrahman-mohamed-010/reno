import { startTransition, useActionState, type FormEvent } from 'react';
import { useAuthActions } from '@convex-dev/auth/react';

export type AuthMode = 'sign-in' | 'sign-up' | 'forgot-password';
type Challenge = { email: string; mode: 'verification' | 'recovery' };
type AuthState = { challenge?: Challenge; error?: string };
type Intent = { type: 'form'; fields: FormData } | { type: 'github' } | { type: 'clear' };

export function useAuthForm({ mode, emailCodes, next }: { mode: AuthMode; emailCodes: boolean; next: string }) {
  const { signIn } = useAuthActions();
  const signup = mode === 'sign-up';
  const reset = mode === 'forgot-password';

  const [state, dispatch, busy] = useActionState(async (previous: AuthState, intent: Intent): Promise<AuthState> => {
    if (intent.type === 'clear') return {};
    if (intent.type === 'github') {
      try { await signIn('github', { redirectTo: next }); return {}; }
      catch { return { error: 'GitHub sign-in couldn’t start. Try again.' }; }
    }

    const { fields } = intent;
    const { challenge } = previous;
    const email = challenge?.email ?? String(fields.get('email') ?? '').trim().toLowerCase();
    try {
      if (reset && !challenge) {
        try { await signIn('password', { flow: 'reset', email }); }
        catch { /* Responses for known and unknown addresses must match. */ }
        return { challenge: { email, mode: 'recovery' } };
      }
      if (challenge) {
        const code = String(fields.get('code') ?? '').trim().toLowerCase();
        const result = await signIn('password', challenge.mode === 'recovery'
          ? { email, code, flow: 'reset-verification', newPassword: String(fields.get('password') ?? '') }
          : { email, code, flow: 'email-verification' });
        return { challenge, error: result.signingIn ? undefined : 'This code is invalid or expired.' };
      }
      const result = await signIn('password', { flow: signup ? 'signUp' : 'signIn', email, password: String(fields.get('password') ?? '') });
      if (result.signingIn) return {};
      return emailCodes ? { challenge: { email, mode: 'verification' } } : { error: 'Reno couldn’t sign you in. Try again.' };
    } catch {
      if (challenge) return { challenge, error: 'This code is invalid or expired.' };
      return { error: signup ? 'Reno couldn’t create the account. If you already registered, sign in.'
        : 'Couldn’t sign in with that email and password.' };
    }
  }, {});

  const { challenge } = state;
  const recovery = challenge?.mode === 'recovery';
  const title = challenge ? recovery ? 'Choose a new password' : 'Verify your email'
    : reset ? 'Reset your password' : signup ? 'Create your Reno account' : 'Sign in to Reno';
  const back = challenge ? reset ? '/sign-in' : mode : signup || reset ? '/sign-in' : '/sign-up';
  const send = (intent: Intent) => { if (!busy) startTransition(() => dispatch(intent)); };
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    send({ type: 'form', fields: new FormData(event.currentTarget) });
  }
  return { challenge, signup, reset, recovery, title, back, busy, error: busy ? undefined : state.error,
    submit, signInWithGitHub: () => send({ type: 'github' }), clearChallenge: () => send({ type: 'clear' }) };
}
