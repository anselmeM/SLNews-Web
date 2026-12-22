import { headers } from "next/headers";
import { auth as betterAuth } from "@/lib/auth";
import { isVerifiedOwnerOrAdminEmail } from "@/lib/auth-callbacks";
import { db } from "@/lib/db";
import { reportError } from "@/lib/error-reporting";

export interface SessionUser {
  id: string;
  name?: string | null;
  email?: string | null;
  image?: string | null;
  role: "USER" | "WRITER" | "EDITOR" | "ADMIN";
}

export interface AppSession {
  user: SessionUser;
}

/**
 * Universal auth() bridge for Salone Daily.
 * Retrieves the authenticated Better Auth user, ensures the app's own User row
 * exists in Postgres, strictly enforces the owner ADMIN whitelist, and returns
 * { user }. Feature code and server actions keep using this one bridge.
 */
export async function auth(): Promise<AppSession | null> {
  try {
    const session = await betterAuth.api.getSession({
      headers: await headers(),
    });
    if (!session) return null;

    const authUser = session.user;
    const emailVerified = authUser.emailVerified === true;
    // Fail closed for unverified identities: an unverified email must never
    // link to a legacy app User row (account takeover) or claim ADMIN.
    if (!emailVerified) return null;

    const email = authUser.email?.trim().toLowerCase() || null;

    const name =
      authUser.name?.trim() || "Salone Daily User";
    const image = authUser.image || null;

    const isAdmin = isVerifiedOwnerOrAdminEmail(email, emailVerified);

    if (email) {
      // Upsert user in Neon Postgres database
      const dbUser = await db.user.upsert({
        where: { email: email.toLowerCase() },
        update: {
          name,
          image,
          ...(isAdmin ? { role: "ADMIN" } : {}),
        },
        create: {
          id: authUser.id,
          email,
          name,
          image,
          role: isAdmin ? "ADMIN" : "USER",
        },
      });

      const safeRole =
        dbUser.role === "ADMIN" && !isAdmin
          ? "EDITOR"
          : (dbUser.role as SessionUser["role"]);

      return {
        user: {
          id: dbUser.id,
          email: dbUser.email,
          name: dbUser.name,
          image: dbUser.image,
          role: isAdmin ? "ADMIN" : safeRole,
        },
      };
    }

    return {
      user: {
        id: authUser.id,
        name,
        image,
        email: null,
        role: "USER",
      },
    };
  } catch (err) {
    // Next throws a "Dynamic server usage" error as a control-flow signal to
    // opt a route out of static rendering — that is not a real failure, so don't
    // report it. Anything else (a Better Auth session lookup or Neon upsert
    // failure) means a signed-in user silently appears signed out, so surface it.
    const message = err instanceof Error ? err.message : String(err);
    if (!message.includes("Dynamic server usage")) {
      reportError(err, { where: "auth()" });
    }
    return null;
  }
}
