/**
 * `/api/mobile/v1/account` — delete the signed-in reader's account and data.
 *
 * Play requires a working deletion path once an app lets people create accounts, and
 * the published policy promises the same thing. The Flutter app calls this from
 * Settings → Salone Daily account → Delete account.
 *
 * Contract (kept in the PR body, since this repository does not track markdown):
 * `DELETE` with the same bearer session token the sync API uses →
 *   200 `{ ok: true, deleted: true }`
 *   401 without a session token
 *   429 above 5 deletions a minute per reader+IP
 * Everything lives in our own Postgres with Better Auth: the app rows, the app
 * User row and the BetterAuthUser row are deleted in one transaction. Deleting
 * the auth user cascades its BetterAuth sessions and credential accounts, so
 * the old session/JWT can no longer authenticate.
 */
import { createHash } from "node:crypto";
import type { NextResponse } from "next/server";
import { noStoreJson as json } from "@/lib/api/responses";
import { db } from "@/lib/db";
import { reportError } from "@/lib/error-reporting";
import { resolveMobileUser } from "@/lib/mobile-sync/resolve-mobile-user";
import { checkDbRateLimit, getClientIp } from "@/lib/rate-limiter";

const WHERE = "api/mobile/v1/account";

const RATE_LIMIT = { maxRequests: 5, windowMs: 60_000 };

/**
 * The rate-limit bucket identity passed to `checkDbRateLimit`.
 *
 * `getClientIp` returns a client-controlled request header and the bucket key is
 * persisted in Postgres, so the identity is hashed in place rather than
 * concatenated into a string: only a fixed-width SHA-256 digest ever reaches the
 * database layer (Prisma binds it as a parameter). Request text therefore cannot
 * be interpreted as query syntax, and the key length cannot grow with the
 * header. Hashing does not change which requests share a bucket.
 */
function rateLimitKey(userId: string, request: Request): string {
  const digest = createHash("sha256")
    .update(userId)
    .update("\0")
    .update(getClientIp(request))
    .digest("hex");
  return `mobile-account-delete:${digest}`;
}

/** Per-user state operations are never cacheable. */

export async function DELETE(request: Request): Promise<NextResponse> {
  let userId: string;
  let authUserId: string;
  try {
    const user = await resolveMobileUser(request.headers);
    if (!user) return json({ error: "Unauthorized" }, 401);
    userId = user.id;
    authUserId = user.authUserId ?? user.id;
  } catch (error) {
    // "We cannot establish who this is" is a 401, not a 500.
    reportError(error, { where: `${WHERE} (auth)` });
    return json({ error: "Unauthorized" }, 401);
  }

  const limit = await checkDbRateLimit(
    rateLimitKey(userId, request),
    RATE_LIMIT
  );
  if (!limit.allowed) {
    const retryAfter = Math.max(1, Math.round(limit.retryAfter));
    return json({ error: "Too many requests" }, 429, {
      "Retry-After": String(retryAfter),
    });
  }

  try {
    // Explicit child deletes keep this independent of cascade behaviour, and make the
    // intent reviewable: these are exactly the rows the policy says are deleted.
    await db.$transaction([
      db.mobileBookmark.deleteMany({ where: { userId } }),
      db.mobileReaction.deleteMany({ where: { userId } }),
      db.mobileFollow.deleteMany({ where: { userId } }),
      db.mobileDevice.deleteMany({ where: { userId } }),
      db.user.deleteMany({ where: { id: userId } }),
      db.betterAuthUser.deleteMany({ where: { id: authUserId } }),
    ]);
  } catch (error) {
    reportError(error, { where: `${WHERE} (rows)` });
    return json(
      {
        error:
          "Could not delete your data right now. Please try again or contact support.",
      },
      500
    );
  }

  return json({ ok: true, deleted: true }, 200);
}
