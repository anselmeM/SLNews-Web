import { db } from "@/lib/db";

/**
 * Digest claims.
 *
 * The cron endpoints are at-least-once: Vercel retries and an operator can
 * trigger them manually. A `DigestRun` row is the claim (its `day` is the
 * primary key), so two runs can never deliver the same digest in parallel. A
 * claim is `pending` while the run delivers and `done` afterwards; a run that
 * delivered nothing releases it so a later run can retry, and a crashed run's
 * stale claim is taken over after [DIGEST_CLAIM_TIMEOUT_MS].
 */

/** A pending claim older than this is presumed dead and may be taken over. */
export const DIGEST_CLAIM_TIMEOUT_MS = 10 * 60_000;

export type DigestClaim =
  | { ok: true; day: string }
  | { ok: false; reason: "already-ran" | "in-progress" };

function isUniqueViolation(error: unknown): boolean {
  return (error as { code?: string }).code === "P2002";
}

/** Claims [day], or reports why another run owns it. */
export async function claimDigestRun(
  day: string,
  now: Date = new Date()
): Promise<DigestClaim> {
  // Two passes: a claim released between the insert and the read can be
  // re-claimed once instead of reporting a phantom owner.
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      await db.digestRun.create({
        data: { day, status: "pending", claimedAt: now },
      });
      return { ok: true, day };
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
    }

    const existing = await db.digestRun.findUnique({ where: { day } });
    if (!existing) continue;
    if (existing.status !== "pending") {
      return { ok: false, reason: "already-ran" };
    }
    if (now.getTime() - existing.claimedAt.getTime() < DIGEST_CLAIM_TIMEOUT_MS) {
      return { ok: false, reason: "in-progress" };
    }
    // Stale claim: take it over only if no other run did the same in between.
    const takenOver = await db.digestRun.updateMany({
      where: { day, status: "pending", claimedAt: existing.claimedAt },
      data: { claimedAt: now },
    });
    return takenOver.count === 1
      ? { ok: true, day }
      : { ok: false, reason: "in-progress" };
  }
  return { ok: false, reason: "in-progress" };
}

/** Marks the digest as delivered; every later run reports `already-ran`. */
export async function finishDigestRun(
  day: string,
  topics = 0
): Promise<void> {
  await db.digestRun.update({
    where: { day },
    data: { status: "done", topics },
  });
}

/** Drops a claim that delivered nothing, so a later run can retry it. */
export async function releaseDigestRun(day: string): Promise<void> {
  await db.digestRun.deleteMany({ where: { day, status: "pending" } });
}
