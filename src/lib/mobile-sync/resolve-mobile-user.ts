/**
 * Resolving the sync caller to a Postgres `User.id`.
 *
 * Mobile clients send `Authorization: Bearer <Better Auth JWT>` minted by
 * `/api/auth/token`; web-originated calls use the Better Auth cookie session.
 * The JWT is verified against the Better Auth JWKS endpoint (issuer and
 * audience are the configured BETTER_AUTH_URL), then the auth user row is read
 * by its `sub`. The app User row is ensured separately because a reader can
 * install the app, sign in and sync before ever opening the website.
 */
import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from "jose";
import { auth as betterAuth } from "@/lib/auth";
import { isVerifiedOwnerOrAdminEmail } from "@/lib/auth-callbacks";
import { db } from "@/lib/db";

export interface MobileUser {
  /**
   * `User.id` in Postgres. For newly created rows this equals the Better Auth
   * user id; a legacy/seed User matched by email keeps its existing id.
   */
  id: string;
  /** Better Auth user id when it differs from the app User id. */
  authUserId?: string;
  email: string | null;
  name: string | null;
  image: string | null;
  role: "USER" | "WRITER" | "EDITOR" | "ADMIN";
}

interface Identity {
  authUserId: string;
  email: string | null;
  name: string;
  image: string | null;
  /** True only when Better Auth has verified the address. */
  emailVerified: boolean;
}

interface StoredUser {
  id: string;
  email: string | null;
  name: string | null;
  image: string | null;
  role: string;
}

const BEARER_PREFIX = "bearer ";
/**
 * The literal this resolver stores when it has no usable name. It is also the
 * marker the backfill treats as "unset": a row carrying it may be updated from
 * Better Auth, while any other stored name is a value the reader (or the web
 * app) set.
 */
const FALLBACK_NAME = "Salone Daily User";
/**
 * Placeholder name saved by builds before the Salone Daily rebrand. Existing
 * rows may still carry it, so keep treating it as "unset" until it is backfilled.
 */
const LEGACY_FALLBACK_NAME = "SLNews User";

function isFallbackName(name: string): boolean {
  const trimmed = name.trim();
  return trimmed === FALLBACK_NAME || trimmed === LEGACY_FALLBACK_NAME;
}

/**
 * Extracts the token from an `Authorization` header. A bare token (no scheme)
 * is accepted too: some clients send the JWT unwrapped. Any other scheme is
 * treated as "no bearer" and falls back to the cookie session.
 */
export function readBearerToken(header: string | null | undefined): string | null {
  if (!header) return null;
  const value = header.trim();
  if (value.length === 0) return null;
  const lower = value.toLowerCase();
  if (lower === "bearer") return null;
  if (lower.startsWith(BEARER_PREFIX)) {
    const token = value.slice(BEARER_PREFIX.length).trim();
    return token.length > 0 ? token : null;
  }
  return value.includes(" ") ? null : value;
}

function normalizedBaseUrl(): string | null {
  const raw = process.env.BETTER_AUTH_URL?.trim();
  if (!raw) return null;
  return raw.replace(/\/+$/, "");
}

let cachedJwks: { baseUrl: string; key: JWTVerifyGetKey } | null = null;

function remoteJwks(baseUrl: string): JWTVerifyGetKey {
  if (cachedJwks?.baseUrl !== baseUrl) {
    cachedJwks = {
      baseUrl,
      key: createRemoteJWKSet(new URL(`${baseUrl}/api/auth/jwks`)),
    };
  }
  return cachedJwks.key;
}

function hasRealEmail(email: string | null | undefined): boolean {
  return typeof email === "string" && email.trim().length > 0;
}

/** `null`, `""` and the fallback literals all mean "the reader has no name yet". */
function isUsableName(name: string | null | undefined): boolean {
  return (
    typeof name === "string" &&
    name.trim().length > 0 &&
    !isFallbackName(name)
  );
}

function normalizeEmail(email: string | null): string | null {
  const trimmed = email?.toLowerCase().trim();
  return trimmed ? trimmed : null;
}

/**
 * The only fields this resolver may write: an email that is missing and a name
 * that is missing or still the fallback. A name a reader chose on the web is
 * never replaced by the Better Auth profile.
 */
function identityBackfill(
  row: Pick<StoredUser, "email" | "name">,
  identity: Identity
): { email?: string; name?: string; image?: string } {
  const data: { email?: string; name?: string; image?: string } = {};
  const email = normalizeEmail(identity.email);
  if (email && !hasRealEmail(row.email)) data.email = email;
  if (isUsableName(identity.name) && !isUsableName(row.name)) {
    data.name = identity.name;
  }
  return data;
}

async function backfillStoredUser(
  id: string,
  data: { email?: string; name?: string; image?: string }
): Promise<StoredUser | null> {
  try {
    return await db.user.update({ where: { id }, data });
  } catch {
    // A unique-email collision (the address already belongs to another row) must
    // not turn a valid sync into a 401: keep the row as it was.
    console.warn(
      "mobile-sync: could not backfill the stored User row; keeping it as is"
    );
    return null;
  }
}

/**
 * Verifies a Better Auth JWT against the JWKS endpoint and reads the profile
 * from the Better Auth user table. Every failure — malformed token, bad
 * signature, expired, wrong issuer/audience, missing config or a deleted user
 * — is `null`, never a throw: an unverifiable token means "not signed in".
 */
export async function resolveBearerIdentity(
  token: string
): Promise<Identity | null> {
  const baseUrl = normalizedBaseUrl();
  if (!baseUrl) return null;

  try {
    const { payload } = await jwtVerify(token, remoteJwks(baseUrl), {
      issuer: baseUrl,
      audience: baseUrl,
    });
    const authUserId =
      typeof payload.sub === "string" && payload.sub.length > 0
        ? payload.sub
        : null;
    if (!authUserId) return null;

    const user = await db.betterAuthUser.findUnique({
      where: { id: authUserId },
      select: {
        id: true,
        name: true,
        email: true,
        image: true,
        emailVerified: true,
      },
    });
    if (!user) return null;

    return {
      authUserId: user.id,
      email: user.email ?? null,
      name: isUsableName(user.name) ? user.name!.trim() : FALLBACK_NAME,
      image: user.image ?? null,
      emailVerified: user.emailVerified === true,
    };
  } catch {
    return null;
  }
}

/**
 * Cookie-session half of the mobile contract. Better Auth validates its own
 * signed session cookie and returns the user; server components/actions use the
 * same `auth.api.getSession` call in `src/auth.ts`.
 */
export async function resolveSessionIdentity(
  headers: Headers
): Promise<Identity | null> {
  try {
    const session = await betterAuth.api.getSession({ headers });
    if (!session?.user) return null;
    return {
      authUserId: session.user.id,
      email: session.user.email ?? null,
      name: isUsableName(session.user.name)
        ? session.user.name.trim()
        : FALLBACK_NAME,
      image: session.user.image ?? null,
      emailVerified: session.user.emailVerified === true,
    };
  } catch {
    return null;
  }
}

/**
 * Finds or creates the app's Postgres User row for a verified identity.
 *
 * The email branch matters: a reader whose app User row predates Better Auth
 * (or a seed/admin row) has a cuid id and a unique email. Creating a second row
 * keyed by the auth id would violate `User.email @unique`, so the existing row
 * is reused and the sync rows hang off its id.
 */
export async function ensureMobileUser(
  identity: Identity
): Promise<MobileUser | null> {
  // An unverified Better Auth identity must not link to a legacy row by email
  // or claim ADMIN; treat it as unauthenticated (the route answers 401).
  if (!identity.emailVerified) return null;
  try {
    const byId = await db.user.findUnique({
      where: { id: identity.authUserId },
    });
    if (byId) {
      const data = identityBackfill(byId, identity);
      if (Object.keys(data).length === 0) return toMobileUser(byId, identity);

      const updated = await backfillStoredUser(byId.id, data);
      return toMobileUser(updated ?? byId, identity);
    }

    const email = normalizeEmail(identity.email);
    if (email) {
      const byEmail = await db.user.findUnique({ where: { email } });
      if (byEmail) {
        const data = identityBackfill(byEmail, identity);
        if (identity.image) data.image = identity.image;
        const updated =
          Object.keys(data).length > 0
            ? await backfillStoredUser(byEmail.id, data)
            : null;
        return toMobileUser(updated ?? byEmail, identity);
      }
    }

    // Same naming/role conventions as `src/auth.ts`: the owner whitelist decides
    // ADMIN, everyone else is USER.
    const isAdmin = isVerifiedOwnerOrAdminEmail(email, identity.emailVerified);
    const created = await db.user.create({
      data: {
        id: identity.authUserId,
        email,
        name: identity.name,
        image: identity.image,
        role: isAdmin ? "ADMIN" : "USER",
      },
    });
    return toMobileUser(created, identity);
  } catch {
    return null;
  }
}

function toMobileUser(
  row: {
    id: string;
    email: string | null;
    name: string | null;
    image: string | null;
    role: string;
  },
  identity: Identity
): MobileUser {
  const isAdmin = isVerifiedOwnerOrAdminEmail(
    row.email ?? identity.email,
    identity.emailVerified
  );
  // `src/auth.ts` refuses to hand out ADMIN to anyone off the whitelist, even if
  // the stored row says otherwise; keep that rule here.
  const role =
    row.role === "ADMIN" && !isAdmin
      ? "EDITOR"
      : (row.role as MobileUser["role"]);
  return {
    id: row.id,
    authUserId: identity.authUserId,
    email: row.email,
    name: row.name ?? identity.name,
    image: row.image,
    role: isAdmin ? "ADMIN" : role,
  };
}

/**
 * Resolves a request to a Postgres user id: bearer token first, cookie session
 * second. Returns `null` when neither yields a user — an unverifiable token
 * never throws, so the route can answer 401 without a try/catch of its own.
 *
 * A `Bearer` header wins even when the token is invalid: a client that sent a
 * token believes it is that user, so falling back to the cookie session would
 * silently answer as somebody else. Only an absent (or non-bearer) header falls
 * back.
 */
export async function resolveMobileUser(
  headers: Headers
): Promise<MobileUser | null> {
  const header = headers.get("authorization");
  if (isBearerHeader(header)) {
    const token = readBearerToken(header);
    if (!token) return null;
    const identity = await resolveBearerIdentity(token);
    return identity ? ensureMobileUser(identity) : null;
  }

  const identity = await resolveSessionIdentity(headers);
  return identity ? ensureMobileUser(identity) : null;
}

/**
 * `Bearer` with an empty token is still the bearer path — it must be a 401,
 * not a cookie fallback — so the route can tell "no header" from "bad header".
 */
export function isBearerHeader(header: string | null | undefined): boolean {
  if (typeof header !== "string") return false;
  const lower = header.trim().toLowerCase();
  return lower === BEARER_PREFIX.trim() || lower.startsWith(BEARER_PREFIX);
}
