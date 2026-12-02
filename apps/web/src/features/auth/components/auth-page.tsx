import { Link } from 'react-router';
import { Button, Chip, Field, Form, FormError, Input, Logo, Mark } from '@reno/ui';
import { useAuthForm, type AuthMode } from '../hooks/use-auth-form';

export function AuthPage({ mode, github, emailCodes, next, routeState }: {
  mode: AuthMode; github: boolean; emailCodes: boolean; next: string; routeState: { returnTo?: string };
}) {
  const { challenge, signup, reset, recovery, title, back, busy, error, submit, signInWithGitHub, clearChallenge } =
    useAuthForm({ mode, emailCodes, next });
  const withGitHub = !challenge && github && !reset;
  return <main className="auth">
    <section className="authMain">
      <header className="authTop">
        <span className="authBrand" role="img" aria-label="Reno"><Mark/></span>
        {!challenge && !reset && <span className="authSwitch">
          {signup ? 'Have an account?' : 'New to Reno?'}{' '}
          <Link className="textLink" to={back} state={routeState}>{signup ? 'Sign in' : 'Create an account'}</Link>
        </span>}
      </header>

      <div className="authForm">
        <h1 id="auth-title">{title}</h1>
        <p className="authLead">{challenge
          ? recovery ? `If ${challenge.email} has an account, Reno sent a recovery code.` : `Enter the verification code sent to ${challenge.email}.`
          : reset ? 'Enter the email address for your account.'
            : signup ? 'See what your coding agents do in your name, and whether what they say is true.'
              : 'Welcome back. Your agents’ activity is waiting for review.'}</p>

        {withGitHub && <>
          <Button className="authWide" disabled={busy} onClick={signInWithGitHub}><Logo name="github"/>Continue with GitHub</Button>
          <div className="authDivider" role="separator"><span>or with email</span></div>
        </>}

        <Form className="authFields" onSubmit={submit} aria-busy={busy} aria-labelledby="auth-title">
          {challenge ? <Field id="auth-code" label="Email code" required>
            <Input name="code" autoComplete="one-time-code" autoCapitalize="none" maxLength={12} pattern="[a-fA-F0-9]{12}" />
          </Field> : <Field id="auth-email" label="Email" required>
            <Input name="email" type="email" autoComplete="username" autoCapitalize="none" maxLength={254} />
          </Field>}
          {(!reset && !challenge || recovery) && <Field id="auth-password" label={recovery ? 'New password' : 'Password'} required
            description={signup || recovery ? 'Use at least 12 characters.' : undefined}>
            <Input name="password" type="password" autoComplete={signup || recovery ? 'new-password' : 'current-password'}
              minLength={signup || recovery ? 12 : undefined} maxLength={1024} />
          </Field>}
          <FormError as="div">{error}</FormError>
          <Button className="authWide" type="submit" variant="primary" disabled={busy}>
            {busy ? 'Please wait…' : challenge ? recovery ? 'Save new password' : 'Verify email' : reset ? 'Send recovery code' : signup ? 'Create account' : 'Sign in'}
          </Button>
        </Form>

        <div className="authLinks">
          {challenge && !reset && <Button variant="ghost" size="sm" onClick={clearChallenge}>Use a different email</Button>}
          {reset && <Link className="textLink" to={back} state={routeState}>Back to sign in</Link>}
          {emailCodes && !reset && !signup && !challenge && <Link className="textLink" to="/forgot-password" state={routeState}>Forgot password?</Link>}
        </div>
      </div>

      <footer className="authFoot">Open source under AGPL-3.0. Your tokens stay encrypted on your Reno server.</footer>
    </section>

    {/* A still from the product: the moment Reno exists for. Decorative, so screen readers skip it. */}
    <aside className="authAside" aria-hidden="true">
      <div className="authShowcase">
        <div className="authPreview">
          <div className="authPreviewHead"><Logo name="slack"/><b>#releases</b><span>via Claude Code · 15:12</span></div>
          <p className="authQuote">“The checkout fix is merged in PR #310. CI passed on that PR.”</p>
          <div className="authClaim">
            <Chip tone="bad" icon="bad">Didn’t match</Chip>
            <span>The checkout fix is merged in PR #310.</span>
          </div>
          <div className="authEvidence"><Logo name="github"/><span><b>PR #310 is still open</b>Merge pending · checked 15:18</span></div>
          <div className="authClaim">
            <Chip tone="ok" icon="good">Matches</Chip>
            <span>CI passed on that PR.</span>
          </div>
        </div>
        <div className="authPitch">
          <h2>Know what your agents told people</h2>
          <p>Reno checks what agents say about pull requests, CI and tickets against GitHub, Linear and Sentry, as of when they said it, and lets you undo what shouldn’t have happened.</p>
        </div>
      </div>
    </aside>
  </main>;
}
