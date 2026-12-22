import { beforeEach, describe, expect, it, vi } from "vitest";

type Row = {
  day: string;
  status: string;
  topics: number;
  claimedAt: Date;
  createdAt: Date;
};

const rows = new Map<string, Row>();

vi.mock("@/lib/db", () => ({
  db: {
    digestRun: {
      create: async ({
        data,
      }: {
        data: { day: string; status: string; claimedAt: Date };
      }) => {
        if (rows.has(data.day)) {
          throw Object.assign(new Error("Unique constraint failed"), {
            code: "P2002",
          });
        }
        const row: Row = {
          ...data,
          topics: 0,
          createdAt: new Date(),
        };
        rows.set(data.day, row);
        return row;
      },
      findUnique: async ({ where }: { where: { day: string } }) =>
        rows.get(where.day) ?? null,
      updateMany: async ({
        where,
        data,
      }: {
        where: { day: string; status: string; claimedAt: Date };
        data: { claimedAt: Date };
      }) => {
        const row = rows.get(where.day);
        if (
          !row ||
          row.status !== where.status ||
          row.claimedAt.getTime() !== where.claimedAt.getTime()
        ) {
          return { count: 0 };
        }
        row.claimedAt = data.claimedAt;
        return { count: 1 };
      },
      update: async ({
        where,
        data,
      }: {
        where: { day: string };
        data: { status: string; topics: number };
      }) => {
        const row = rows.get(where.day);
        if (!row) throw new Error("missing row");
        Object.assign(row, data);
        return row;
      },
      deleteMany: async ({
        where,
      }: {
        where: { day: string; status?: string };
      }) => {
        const row = rows.get(where.day);
        if (!row) return { count: 0 };
        if (where.status && row.status !== where.status) return { count: 0 };
        rows.delete(where.day);
        return { count: 1 };
      },
    },
  },
}));

const { claimDigestRun, finishDigestRun, releaseDigestRun } = await import(
  "../digest-claim"
);

const DAY = "2026-11-17";

describe("digest claim lifecycle", () => {
  beforeEach(() => rows.clear());

  it("gives one run the claim and refuses the rest after it finishes", async () => {
    expect(await claimDigestRun(DAY)).toEqual({ ok: true, day: DAY });
    await finishDigestRun(DAY, 2);

    expect(await claimDigestRun(DAY)).toEqual({
      ok: false,
      reason: "already-ran",
    });
  });

  it("reports a live claim as in progress", async () => {
    await claimDigestRun(DAY, new Date("2026-11-17T06:30:00Z"));

    expect(
      await claimDigestRun(DAY, new Date("2026-11-17T06:35:00Z"))
    ).toEqual({ ok: false, reason: "in-progress" });
  });

  it("takes over a claim a crashed run left behind", async () => {
    const start = new Date("2026-11-17T06:30:00Z");
    await claimDigestRun(DAY, start);

    const later = new Date(start.getTime() + 11 * 60_000);
    expect(await claimDigestRun(DAY, later)).toEqual({ ok: true, day: DAY });
  });

  it("lets a later run retry after the claim was released", async () => {
    await claimDigestRun(DAY);
    await releaseDigestRun(DAY);

    expect(await claimDigestRun(DAY)).toEqual({ ok: true, day: DAY });
  });

  it("does not release a finished run", async () => {
    await claimDigestRun(DAY);
    await finishDigestRun(DAY, 1);
    await releaseDigestRun(DAY);

    expect(await claimDigestRun(DAY)).toEqual({
      ok: false,
      reason: "already-ran",
    });
  });
});
