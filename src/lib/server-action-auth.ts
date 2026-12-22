import { headers } from "next/headers";
import { auth } from "@/auth";

/**
 * Guards for `"use server"` mutations that the scheduler also calls.
 *
 * Every exported function of a `"use server"` module is callable by any client
 * that knows its action id, so a mutation must authorise the caller itself. The
 * cron routes import the same functions, but they run inside their own request,
 * so the bearer secret is still readable from the headers there.
 */

const STAFF_ROLES: readonly string[] = ["ADMIN", "EDITOR", "WRITER"];

async function sessionRole(): Promise<string | null> {
  const session = await auth();
  if (!session?.user?.id) return null;
  return session.user.role ?? null;
}

/** True when the request carries the scheduler's own bearer secret. */
async function cronAuthorised(): Promise<boolean> {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false;
  const authorization = (await headers()).get("authorization");
  return authorization === `Bearer ${secret}`;
}

/** Allows an admin session or the scheduler. */
export async function requireAdminOrCron(): Promise<void> {
  if ((await sessionRole()) === "ADMIN") return;
  if (await cronAuthorised()) return;
  throw new Error("Unauthorized");
}

/** Allows any staff session (admin, editor, writer) or the scheduler. */
export async function requireStaffOrCron(): Promise<void> {
  const role = await sessionRole();
  if (role && STAFF_ROLES.includes(role)) return;
  if (await cronAuthorised()) return;
  throw new Error("Unauthorized");
}
