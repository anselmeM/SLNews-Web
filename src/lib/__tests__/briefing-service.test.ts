import { beforeEach, describe, expect, it, vi } from "vitest";

const userFindMany = vi.fn();
const fetchMixedHomeFeed = vi.fn();
const sendPushNotifications = vi.fn();

/** In-memory stand-in for the DigestRun claim table. */
const claims = new Map<string, string>();

vi.mock("@/lib/db", () => ({
  db: { user: { findMany: (...args: unknown[]) => userFindMany(...args) } },
}));

vi.mock("@/lib/push/digest-claim", () => ({
  claimDigestRun: vi.fn(async (day: string) => {
    const status = claims.get(day);
    if (status === undefined) {
      claims.set(day, "pending");
      return { ok: true, day };
    }
    return {
      ok: false,
      reason: status === "pending" ? "in-progress" : "already-ran",
    };
  }),
  finishDigestRun: vi.fn(async (day: string) => {
    claims.set(day, "done");
  }),
  releaseDigestRun: vi.fn(async (day: string) => {
    claims.delete(day);
  }),
}));

vi.mock("@/lib/news-service", () => ({
  fetchMixedHomeFeed: (...args: unknown[]) => fetchMixedHomeFeed(...args),
}));

vi.mock("@/lib/digest-generator", () => ({
  buildPersonalizedDigest: () => ({
    leadStory: { title: "Lead story" },
    totalReadTimeMinutes: 2,
  }),
}));

vi.mock("@/app/actions/push-actions", () => ({
  sendPushNotifications: (...args: unknown[]) => sendPushNotifications(...args),
}));

const { sendMorningBriefing } = await import("../briefing-service");

const NOW = new Date("2026-12-21T07:00:00Z");
const DAY = "briefing:2026-12-21";

describe("sendMorningBriefing", () => {
  beforeEach(() => {
    claims.clear();
    userFindMany.mockReset();
    userFindMany.mockResolvedValue([
      { id: "u1", name: "A", preferredTopics: [] },
    ]);
    fetchMixedHomeFeed.mockReset();
    fetchMixedHomeFeed.mockResolvedValue([{ id: "a1" }]);
    sendPushNotifications.mockReset();
    sendPushNotifications.mockResolvedValue({ sent: 1 });
  });

  it("delivers one briefing per subscriber and completes the day", async () => {
    userFindMany.mockResolvedValue([
      { id: "u1", name: "A", preferredTopics: [] },
      { id: "u2", name: "B", preferredTopics: [] },
    ]);

    const result = await sendMorningBriefing(NOW);

    expect(result).toEqual({ sent: 2 });
    expect(sendPushNotifications).toHaveBeenCalledTimes(2);
    expect(claims.get(DAY)).toBe("done");
  });

  it("does not deliver twice on the same day", async () => {
    await sendMorningBriefing(NOW);

    const second = await sendMorningBriefing(NOW);

    expect(second).toEqual({ sent: 0, skipped: "already-ran" });
    expect(sendPushNotifications).toHaveBeenCalledTimes(1);
  });

  it("does not broadcast when nobody subscribed", async () => {
    userFindMany.mockResolvedValue([]);

    const result = await sendMorningBriefing(NOW);

    expect(result.sent).toBe(0);
    expect(sendPushNotifications).not.toHaveBeenCalled();
  });

  it("releases the claim when nothing was delivered so a later run retries", async () => {
    sendPushNotifications.mockResolvedValue({ sent: 0 });

    const first = await sendMorningBriefing(NOW);

    expect(first.sent).toBe(0);
    expect(claims.has(DAY)).toBe(false);

    sendPushNotifications.mockResolvedValue({ sent: 1 });
    const retry = await sendMorningBriefing(NOW);

    expect(retry.sent).toBe(1);
    expect(sendPushNotifications).toHaveBeenCalledTimes(2);
  });

  it("counts a native delivery as delivered", async () => {
    sendPushNotifications.mockResolvedValue({
      sent: 0,
      native: { sent: 1, failed: 0, invalid: 0 },
    });

    const result = await sendMorningBriefing(NOW);

    expect(result.sent).toBe(1);
    expect(claims.get(DAY)).toBe("done");
  });
});
