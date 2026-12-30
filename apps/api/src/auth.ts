import { BRAND, type Env, LIMITS } from '@oxcloud/config';
import { type Database, schema } from '@oxcloud/db';
import { betterAuth } from 'better-auth';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { and, eq, gt, isNull, sql } from 'drizzle-orm';

export const CLIENT_IP_HEADER = 'x-oxc-client-ip';
const DAY_SECONDS = 86_400;

/** Invitations still waiting for this address. */
export function pendingInvitations(db: Database, email: string) {
  return db
    .select()
    .from(schema.invitations)
    .where(
      and(
        eq(sql`lower(${schema.invitations.email})`, email.toLowerCase()),
        isNull(schema.invitations.acceptedAt),
        isNull(schema.invitations.revokedAt),
        gt(schema.invitations.expiresAt, sql`now()`),
      ),
    );
}

export function createAuth(env: Env, db: Database) {
  const production = env.OXCLOUD_MODE === 'production';
  return betterAuth({
    appName: BRAND.name,
    baseURL: env.API_URL,
    basePath: '/v1/auth',
    secret: env.OXCLOUD_AUTH_SECRET,
    trustedOrigins: [env.PANEL_URL],
    telemetry: { enabled: false },
    database: drizzleAdapter(db, {
      provider: 'pg',
      schema: {
        user: schema.user,
        session: schema.session,
        account: schema.account,
        verification: schema.verification,
        rateLimit: schema.rateLimit,
      },
    }),
    emailAndPassword: {
      enabled: true,
      minPasswordLength: LIMITS.auth.minPasswordLength,
      revokeSessionsOnPasswordReset: true,
      resetPasswordTokenExpiresIn: LIMITS.auth.resetTokenTtlMinutes * 60,
      // No mail provider is bundled: messages are stored in the local mailbox.
      async sendResetPassword({ user, token }) {
        await db.insert(schema.devEmails).values({
          recipient: user.email,
          subject: 'Redefinição de senha da OxCloud',
          body: `${env.PANEL_URL}/redefinir-senha?token=${encodeURIComponent(token)}`,
        });
      },
    },
    session: { expiresIn: LIMITS.auth.sessionDays * DAY_SECONDS, updateAge: DAY_SECONDS },
    rateLimit: {
      enabled: true,
      storage: 'database',
      window: LIMITS.auth.rateLimitWindowSec,
      max: LIMITS.auth.rateLimitMax * 10,
      customRules: {
        '/sign-in/email': { window: LIMITS.auth.rateLimitWindowSec, max: LIMITS.auth.rateLimitMax },
        '/sign-up/email': { window: LIMITS.auth.rateLimitWindowSec, max: LIMITS.auth.rateLimitMax },
        '/request-password-reset': { window: LIMITS.auth.rateLimitWindowSec, max: 3 },
      },
    },
    advanced: {
      cookiePrefix: 'oxc',
      useSecureCookies: production,
      ipAddress: { ipAddressHeaders: [CLIENT_IP_HEADER] },
    },
    socialProviders:
      env.GITHUB_LOGIN_CLIENT_ID && env.GITHUB_LOGIN_CLIENT_SECRET
        ? {
            github: {
              clientId: env.GITHUB_LOGIN_CLIENT_ID,
              clientSecret: env.GITHUB_LOGIN_CLIENT_SECRET,
              disableSignUp: !env.OXCLOUD_ALLOW_SIGNUP,
            },
          }
        : {},
    databaseHooks: {
      user: {
        create: {
          // A new account without an invitation starts with a workspace of its own.
          async after(user) {
            if ((await pendingInvitations(db, user.email)).length > 0) return;
            await db.transaction(async (tx) => {
              const [workspace] = await tx
                .insert(schema.workspaces)
                .values({ name: `Workspace de ${user.name.split(' ')[0] || 'trabalho'}` })
                .returning();
              await tx
                .insert(schema.memberships)
                .values({ workspaceId: workspace!.id, userId: user.id, role: 'owner' });
            });
          },
        },
      },
    },
  });
}

export type Auth = ReturnType<typeof createAuth>;
