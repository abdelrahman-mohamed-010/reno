import GitHub from '@auth/core/providers/github';
import Resend from '@auth/core/providers/resend';
import { Password } from '@convex-dev/auth/providers/Password';
import { convexAuth } from '@convex-dev/auth/server';
import { ConvexError } from 'convex/values';
import { z } from 'zod';
import { env } from './_generated/server';
import { emailAuthConfigured, githubAuthConfigured } from './model/features';

const emailAddress = z.string().trim().toLowerCase().max(254).email();

function emailCode(purpose: 'verification' | 'recovery') {
  const subject = purpose === 'verification' ? 'Verify your Reno account' : 'Reset your Reno password';
  return Resend({
    id: `reno-${purpose}`,
    from: env.RENO_AUTH_FROM,
    apiKey: env.AUTH_RESEND_KEY,
    maxAge: 10 * 60,
    async generateVerificationToken() {
      return [...crypto.getRandomValues(new Uint8Array(6))].map((part) => part.toString(16).padStart(2, '0')).join('');
    },
    async sendVerificationRequest({ identifier, provider, token }) {
      const result = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: { Authorization: `Bearer ${provider.apiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          from: provider.from, to: [identifier], subject,
          text: `Your Reno code is ${token}. It expires in 10 minutes.`,
        }),
        signal: AbortSignal.timeout(8000),
      });
      if (!result.ok) throw new ConvexError('Reno couldn’t send the email. Try again in a moment.');
    },
  });
}

export const { auth, signIn, signOut, store, isAuthenticated } = convexAuth({
  providers: [
    Password({
      profile(params) {
        const email = emailAddress.safeParse(params.email);
        if (!email.success) throw new ConvexError('Enter a valid email address.');
        if (typeof params.password === 'string' && params.password.length > 1024) throw new ConvexError('Password is too long.');
        return { email: email.data };
      },
      validatePasswordRequirements(password) {
        if (typeof password !== 'string' || password.length < 12 || password.length > 1024) {
          throw new ConvexError('Use between 12 and 1024 characters for your password.');
        }
      },
      ...(emailAuthConfigured() && { verify: emailCode('verification'), reset: emailCode('recovery') }),
    }),
    ...(githubAuthConfigured() ? [GitHub({ authorization: { params: { scope: 'read:user user:email' } } })] : []),
  ],
});
