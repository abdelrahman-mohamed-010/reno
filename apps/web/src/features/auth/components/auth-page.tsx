import { Link } from 'react-router';
import { Button, Field, Form, FormError, Input, Logo, Mark } from '@reno/ui';
import { useAuthForm, type AuthMode } from '../hooks/use-auth-form';

export function AuthPage({ mode, github, emailCodes, next, routeState }: {
  mode: AuthMode; github: boolean; emailCodes: boolean; next: string; routeState: { returnTo?: string };
}) {
  const { challenge, signup, reset, recovery, title, back, busy, error, submit, signInWithGitHub, clearChallenge } =
    useAuthForm({ mode, emailCodes, next });
  return <main className="launch">
    <section className="launchCard" aria-labelledby="auth-title">
      <div className="mb-(--space-8) flex items-center gap-(--space-4) font-semibold"><Mark/>Reno</div>
      <h1 id="auth-title">{title}</h1>
      <p>{challenge
        ? recovery ? `If ${challenge.email} has an account, Reno sent a recovery code.` : `Enter the verification code sent to ${challenge.email}.`
        : reset ? 'Enter the email address for your account.'
          : signup ? 'Review captured Claude Code actions in your workspace.'
            : 'Access your activity, sessions, and connected tools.'}</p>
      <Form className="mt-(--space-8)" onSubmit={submit} aria-busy={busy}>
        {challenge ? <Field id="auth-code" label="Email code" required>
          <Input name="code" autoComplete="one-time-code" autoCapitalize="none" maxLength={12}
            pattern="[a-fA-F0-9]{12}" />
        </Field> : <Field id="auth-email" label="Email" required>
          <Input name="email" type="email" autoComplete="username" autoCapitalize="none" maxLength={254} />
        </Field>}
        {(!reset && !challenge || recovery) && <Field id="auth-password" label={recovery ? 'New password' : 'Password'} required
          description={signup || recovery ? 'Use at least 12 characters.' : undefined}>
          <Input name="password" type="password"
            autoComplete={signup || recovery ? 'new-password' : 'current-password'}
            minLength={signup || recovery ? 12 : undefined} maxLength={1024} />
        </Field>}
        <FormError as="div">{error}</FormError>
        <Button type="submit" variant="primary" disabled={busy}>
          {busy ? 'Please wait…' : challenge ? recovery ? 'Save new password' : 'Verify email' : reset ? 'Send recovery code' : signup ? 'Create account' : 'Sign in'}
        </Button>
        {!challenge && github && !reset && <Button disabled={busy} onClick={signInWithGitHub}><Logo name="github"/>Continue with GitHub</Button>}
      </Form>
      <div className="mt-(--space-8) flex flex-wrap items-center justify-between gap-(--space-4)">
        {challenge && !reset
          ? <Button variant="ghost" size="sm" onClick={clearChallenge}>Use a different email</Button>
          : <Link className="textLink" to={back} state={routeState}>{signup || reset ? 'Back to sign in' : 'Create an account'}</Link>}
        {emailCodes && !reset && !signup && !challenge && <Link className="textLink" to="/forgot-password" state={routeState}>Forgot password?</Link>}
      </div>
    </section>
  </main>;
}
