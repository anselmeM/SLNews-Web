# Better Auth operations

Last verified: 2026-12-14.

This is the runbook for the Salone Daily auth stack (web, mobile APIs, and
SLNewsAPIScapper). The migration architecture is in the app's internal
`BETTER-AUTH-MIGRATION.md`; this file is the day-two operator reference.

## Runtime shape

- **Web/Auth**: Next.js route `src/app/api/auth/[...all]/route.ts` → Better Auth
  instance in `src/lib/auth.ts` → Prisma adapter on the same Neon Postgres as
  reader data. Auth tables are `BetterAuthUser`, `BetterAuthSession`,
  `BetterAuthAccount`, `BetterAuthVerification`, `BetterAuthJwks`.
- **Bearer session + JWT**: the mobile client signs in with email/password;
  Better Auth returns the opaque session token in `set-auth-token`. The client
  exchanges that for a JWT at `GET /api/auth/token` (Bearer session required).
  JWTs are signed with `iss`/`aud` = `BETTER_AUTH_URL` and expire after **5
  minutes**. The app caches them only until `exp` minus 30 seconds.
- **Web/mobile APIs**: `src/auth.ts` gets the cookie session via Better Auth;
  `src/lib/mobile-sync/resolve-mobile-user.ts` verifies the mobile JWT against
  `${BETTER_AUTH_URL}/api/auth/jwks` and looks up the `BetterAuthUser` row.
- **Scraper**: `SLNewsAPIScapper/src/auth/betterAuth.ts` verifies the same JWT
  via remote JWKS with issuer/audience = `BETTER_AUTH_URL`. Production falls
  back to `https://sl-news.vercel.app` when the Render env is unset; an explicit
  env always wins. That default must be overridden when the custom domain goes
  live.
- **Account deletion**: `DELETE /api/mobile/v1/account` removes the app's rows,
  the app `User`, and the Better Auth identity in one Prisma transaction. The
  mobile API rejects an old JWT after deletion because it looks up the auth
  user; the scraper is stateless, so it may keep accepting the token until its
  5-minute expiry. That short tail is the accepted launch risk.

## Environment and origins

- `BETTER_AUTH_SECRET`: high-entropy secret, **Preview and Production use
  different values**. Never commit it or paste it into a ticket/doc. Rotate via
  the Vercel CLI (stdin) and redeploy.
- `BETTER_AUTH_URL`: canonical web origin, no trailing `/api/auth`. Currently
  `https://sl-news.vercel.app` in Vercel Production and Render. Preview derives
  `https://$VERCEL_URL`; local/CI use `http://localhost:3000`. When D2 lands,
  change Vercel Production, Render, and GitHub App repo variable
  `SLNEWS_WEB_URL` to `https://salonedaily.sl` together.
- Trusted origins in `src/lib/auth.ts`: the current base URL,
  `salonedaily://`, `https://salonedaily.sl`, `https://www.salonedaily.sl`,
  `https://sl-news.vercel.app`, plus optional comma-separated
  `BETTER_AUTH_TRUSTED_ORIGINS`.
- Clerk env entries and GitHub secrets were removed on 2026-12-14 after the
  Better Auth production checks passed. The old Clerk dashboard project/keys
  still need deactivation by the owner; never re-enable them as a rollback.

## Abuse controls and launch posture

- `src/lib/auth.ts` sets Better Auth's `rateLimit`: production enabled, global
  bucket 100 requests per 10 s per IP/path, and **3 requests per 10 s** for
  `/sign-in/*` and `/sign-up/*`. Better Auth's built-in password-reset/verification
  buckets are 3 per 60 s if those flows are enabled later.
- Storage is Better Auth's process-local memory store. It is fast and needs no
  table, but serverless instances do not share it. This is a known residual; if
  abuse appears, move to a shared store (database/edge firewall) and add an
  alert. The live production check on 2026-12-14 returned `401,401,401,429,429`
  for five rapid failed sign-ins and `X-Retry-After: 10`.
- Email verification and self-service password reset are **not enabled** for the
  closed-test launch: there is no sending mailbox/provider yet (D2). The app
  does not advertise a recovery link. Do not open public signup or claim
  recovery until a mail provider is configured and both flows are tested.
- **Public sign-up is disabled** in `src/lib/auth.ts`
  (`emailAndPassword.disableSignUp: true`) and sign-in requires a verified
  address (`requireEmailVerification: true`). An unverified Better Auth identity
  cannot sign in, link to an existing app `User` row by email, or hold `ADMIN`
  in either `src/auth.ts` or the mobile resolver. This closes the pre-fix
  takeover path where signing up with an owner/legacy email inherited its rows
  and role. `autoSignIn` is off; sign-up requests fail with
  `EMAIL_PASSWORD_SIGN_UP_DISABLED`.
- **Safe owner bootstrap**: provision the owner out-of-band with
  `OWNER_PASSWORD='<at least 8 chars>' npm run provision:owner -- --email
  <whitelisted email> [--name "Owner"]`. The script refuses emails outside the
  owner/admin whitelist, marks the Better Auth user verified, upserts the
  credential password hash, and sets the app `User` row to `ADMIN` with
  `emailVerified`. The password is read from the environment only; never pass
  it on the command line. To repair an existing unverified account, rerun the
  same command for that whitelisted owner email.
- Password minimum is 8 characters. No MFA, passkeys, social login or email
  OTP are enabled for v1.

## Sessions, tokens, revocation

- Cookie sessions live in `BetterAuthSession`; `nextCookies()` is last in the
  plugin list so server actions can set cookies. Use HTTPS in production.
- Mobile JWTs are stateless for the scraper. A token from a deleted account is
  rejected immediately by the web mobile API (DB lookup) but may remain valid
  at the scraper for at most 5 minutes. To tighten further, shorten
  `expirationTime` in `src/lib/auth.ts` (and update the app cache behaviour) or
  add a scraper-side revocation/introspection check.
- The post-deploy check on 2026-12-14 decoded a fresh production JWT and
  confirmed `exp - iat = 300` seconds (the previous 15-minute value was replaced
  by the hardening PR).
- Better Auth/JWT signing keys live in `BetterAuthJwks`. Do not delete them
  while tokens are live; JWKS is public at `/api/auth/jwks`.

## Data, migrations, backup

- Migration `20261214194500_add_better_auth` is additive. Apply via the
  `db-schema.yml` workflow (`preview` → `apply` → verify), never `prisma db
  push` against production. The production apply on 2026-12-14 verified the
  schema matches.
- Neon point-in-time backups cover the `BetterAuth*` tables along with the app
  data. Test a restore into a non-production branch before relying on it.
- Deletion is a single transaction; do not split the app-row deletion from the
  auth-identity deletion.

## Monitoring and incident response

- **Post-deploy check for W-01**: after deploying the sign-up/verification fix,
  inspect production `BetterAuthUser` and app `User` rows for any unexpected
  `ADMIN` accounts or unverified identities created before the fix. Any
  unexpected admin should be demoted and its sessions revoked; legitimate
  owners are re-provisioned with `npm run provision:owner` above.
- `src/auth.ts` sends unexpected session lookup/upsert failures through
  `reportError()` (Sentry). Better Auth auth route/rate-limit logs stay in
  Vercel logs. Watch for repeated 401/429 bursts and 5xx on `/api/auth/*`.
- JWKS outage on the scraper: verify
  `https://sl-news.vercel.app/api/auth/jwks` returns 200 and that Render has
  the right `BETTER_AUTH_URL`. Scraper logs emit a stable jose error code only
  (never the token).
- If sign-in is broken, check Vercel env presence/URL, Neon connectivity,
  `BETTER_AUTH_URL` vs JWT issuer/audience, and whether a secret rotation or
  migration is accidentally half-applied. Do not “fix” it by disabling auth.
- Rotate `BETTER_AUTH_SECRET` via `vercel env add BETTER_AUTH_SECRET --force`
  from stdin, redeploy, and expect existing signed cookie sessions to be
  invalidated; test sign-in immediately. Keep Production and Preview values
  separate.

## Rollback and retiring Clerk

- Rollback for Better Auth is a previous Better Auth deployment, not the old
  Clerk deployment. Once any real reader account exists, rolling back to Clerk
  would split identities and break deletion guarantees. The additive
  `BetterAuth*` tables are safe to leave in place.
- Clerk's Vercel env entries (`CLERK_SECRET_KEY`, `NEXT_PUBLIC_CLERK_*`) and the
  GitHub `CLERK_PUBLISHABLE_KEY` / `CLERK_SECRET_KEY` secrets were removed on
  2026-12-14 after the production smoke passed. The old Clerk dashboard
  project/keys are no longer used and should be deactivated when the owner has
  dashboard access; they are not a rollback path.
- The web build must have `BETTER_AUTH_URL` (or the deliberate preview
  fallback) and `BETTER_AUTH_SECRET`; a build failure from a missing secret is
  expected fail-closed behaviour, not a reason to commit a default secret.
