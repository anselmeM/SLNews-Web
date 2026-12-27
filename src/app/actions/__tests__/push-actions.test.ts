import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PushNotificationOptions } from "../push-actions";

const subscriptionFindMany = vi.fn();
const subscriptionDeleteMany = vi.fn();
const userFindMany = vi.fn();
const sendNativePush = vi.fn();
const sendTopicPush = vi.fn();
const isFcmConfigured = vi.fn();
const setVapidDetails = vi.fn();
const sendNotification = vi.fn();
const requireStaffOrCron = vi.fn();

vi.mock("@/lib/db", () => ({
  db: {
    pushSubscription: {
      findMany: (...args: unknown[]) => subscriptionFindMany(...args),
      deleteMany: (...args: unknown[]) => subscriptionDeleteMany(...args),
    },
    user: { findMany: (...args: unknown[]) => userFindMany(...args) },
  },
}));

vi.mock("web-push", () => ({
  default: {
    setVapidDetails: (...args: unknown[]) => setVapidDetails(...args),
    sendNotification: (...args: unknown[]) => sendNotification(...args),
  },
}));

vi.mock("@/lib/push/fcm", () => ({
  isFcmConfigured: () => isFcmConfigured(),
  sendNativePush: (...args: unknown[]) => sendNativePush(...args),
  sendTopicPush: (...args: unknown[]) => sendTopicPush(...args),
}));

vi.mock("@/lib/server-action-auth", () => ({
  requireStaffOrCron: () => requireStaffOrCron(),
}));

const { sendPushNotifications } = await import("../push-actions");

/** 12:00 UTC, so a noon–14:00 UTC window is quiet at offset 0. */
const NOW = new Date("2026-12-01T12:00:00Z");
const SUBSCRIPTION = {
  endpoint: "https://push.example/sub",
  keys: { p256dh: "p256dh", auth: "auth" },
};
const PREF_SELECT = {
  id: true,
  quietHoursStart: true,
  quietHoursEnd: true,
  timezoneOffsetMinutes: true,
};

const QUIET = { start: 12 * 60, end: 14 * 60 };
const AWAKE = { start: 22 * 60, end: 7 * 60 };

function recipient(
  id: string,
  quiet: { start: number | null; end: number | null; offset?: number } = {
    start: null,
    end: null,
  }
) {
  return {
    id,
    quietHoursStart: quiet.start,
    quietHoursEnd: quiet.end,
    timezoneOffsetMinutes: quiet.offset ?? 0,
  };
}

describe("sendPushNotifications quiet hours", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
    vi.stubEnv("NEXT_PUBLIC_VAPID_PUBLIC_KEY", "test-public-key");
    vi.stubEnv("VAPID_PRIVATE_KEY", "test-private-key");
    requireStaffOrCron.mockResolvedValue(undefined);
    userFindMany.mockResolvedValue([]);
    subscriptionFindMany.mockResolvedValue([SUBSCRIPTION]);
    subscriptionDeleteMany.mockResolvedValue({ count: 0 });
    sendNotification.mockResolvedValue(undefined);
    isFcmConfigured.mockReturnValue(true);
    sendNativePush.mockResolvedValue({ sent: 1, failed: 0, invalid: 0 });
    sendTopicPush.mockImplementation(async (topic: string) => ({
      ok: true,
      topic,
    }));
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
  });

  it("suppresses a single addressed reader inside their quiet hours", async () => {
    userFindMany.mockResolvedValue([recipient("quiet-reader", QUIET)]);

    const result = await sendPushNotifications(
      "Morning briefing",
      "Lead story",
      "/digest",
      { userId: "quiet-reader", category: "briefing" }
    );

    expect(result).toEqual({ sent: 0 });
    expect(userFindMany).toHaveBeenCalledTimes(1);
    expect(userFindMany).toHaveBeenCalledWith({
      where: { id: { in: ["quiet-reader"] } },
      select: PREF_SELECT,
    });
    expect(subscriptionFindMany).not.toHaveBeenCalled();
    expect(sendNotification).not.toHaveBeenCalled();
    expect(sendNativePush).not.toHaveBeenCalled();
    expect(sendTopicPush).not.toHaveBeenCalled();
  });

  it("returns sent 0 without error when every addressed reader is quiet", async () => {
    userFindMany.mockResolvedValue([
      recipient("quiet-1", QUIET),
      recipient("quiet-2", QUIET),
    ]);

    const result = await sendPushNotifications(
      "Morning briefing",
      "Lead story",
      "/digest",
      { userIds: ["quiet-1", "quiet-2"], category: "briefing" }
    );

    expect(result).toEqual({ sent: 0 });
    expect(result.error).toBeUndefined();
    expect(subscriptionFindMany).not.toHaveBeenCalled();
    expect(sendNotification).not.toHaveBeenCalled();
    expect(sendNativePush).not.toHaveBeenCalled();
  });

  it("delivers to a reader outside their quiet hours on both channels", async () => {
    userFindMany.mockResolvedValue([recipient("awake-reader", AWAKE)]);

    const result = await sendPushNotifications(
      "Market Price Alert",
      "Rice is up",
      "/market",
      { userId: "awake-reader", category: "market" }
    );

    expect(result).toEqual({
      sent: 1,
      native: { sent: 1, failed: 0, invalid: 0 },
    });
    expect(subscriptionFindMany).toHaveBeenCalledWith({
      take: 1000,
      where: { userId: "awake-reader" },
    });
    expect(sendNotification).toHaveBeenCalledTimes(1);
    expect(sendNativePush).toHaveBeenCalledTimes(1);
    expect(sendNativePush.mock.calls[0]![1]).toEqual({
      userId: "awake-reader",
      userIds: undefined,
    });
  });

  it("filters only suppressed recipients from a userIds batch, without mutating the options", async () => {
    const frozenIds = Object.freeze([
      "quiet-1",
      "awake-1",
      "quiet-2",
      "awake-2",
      "awake-1",
    ]) as unknown as string[];
    const opts: PushNotificationOptions = Object.freeze({
      userIds: frozenIds,
      category: "briefing",
      tag: "slnews-morning-briefing-2026-12-01",
    });
    userFindMany.mockResolvedValue([
      recipient("quiet-1", QUIET),
      recipient("awake-1", AWAKE),
      recipient("quiet-2", QUIET),
      recipient("awake-2", { start: null, end: null }),
    ]);

    const result = await sendPushNotifications(
      "Morning briefing",
      "Lead story",
      "/digest",
      opts
    );

    // Only the addressed users are queried, once, deduplicated.
    expect(userFindMany).toHaveBeenCalledTimes(1);
    expect(userFindMany).toHaveBeenCalledWith({
      where: { id: { in: ["quiet-1", "awake-1", "quiet-2", "awake-2"] } },
      select: PREF_SELECT,
    });
    // Both channels are narrowed to the awake recipients.
    expect(subscriptionFindMany).toHaveBeenCalledWith({
      take: 1000,
      where: { userId: { in: ["awake-1", "awake-2"] } },
    });
    expect(sendNativePush.mock.calls[0]![1]).toEqual({
      userId: undefined,
      userIds: ["awake-1", "awake-2"],
    });
    expect(result.sent).toBe(1);
    // The caller's frozen array and options are untouched.
    expect(opts.userIds).toBe(frozenIds);
    expect(opts.userIds).toEqual([
      "quiet-1",
      "awake-1",
      "quiet-2",
      "awake-2",
      "awake-1",
    ]);
  });

  it("evaluates quiet hours in the reader's saved timezone", async () => {
    // 12:00 UTC is 22:00 at UTC+10, the start of a 22:00–07:00 window.
    userFindMany.mockResolvedValue([
      recipient("tz-quiet", { start: 22 * 60, end: 7 * 60, offset: 600 }),
      recipient("utc-awake", AWAKE),
    ]);

    const result = await sendPushNotifications(
      "Briefing",
      "Body",
      "/digest",
      { userIds: ["tz-quiet", "utc-awake"], category: "briefing" }
    );

    expect(sendNativePush.mock.calls[0]![1]).toEqual({
      userId: undefined,
      userIds: ["utc-awake"],
    });
    expect(subscriptionFindMany).toHaveBeenCalledWith({
      take: 1000,
      where: { userId: { in: ["utc-awake"] } },
    });
    expect(result.sent).toBe(1);
  });

  it("does not suppress readers with no saved window or no user row", async () => {
    userFindMany.mockResolvedValue([
      recipient("cleared-reader", { start: null, end: null }),
    ]);

    await sendPushNotifications("Briefing", "Body", "/digest", {
      userIds: ["cleared-reader", "unknown-reader"],
      category: "briefing",
    });

    expect(sendNativePush.mock.calls[0]![1]).toEqual({
      userId: undefined,
      userIds: ["cleared-reader", "unknown-reader"],
    });
  });

  it("sends breaking news to the salonedaily topic without checking quiet hours", async () => {
    const result = await sendPushNotifications("Breaking News", "Body", "/", {
      category: "breaking",
      targets: ["breaking"],
    });

    expect(userFindMany).not.toHaveBeenCalled();
    expect(sendTopicPush).toHaveBeenCalledTimes(1);
    expect(sendTopicPush).toHaveBeenCalledWith(
      "salonedaily_breaking",
      expect.objectContaining({
        title: "Breaking News",
        body: "Body",
        url: "/",
        category: "breaking",
      })
    );
    expect(sendNativePush).not.toHaveBeenCalled();
    expect(result.nativeTopics).toEqual([
      { topic: "salonedaily_breaking", ok: true },
    ]);
    // The browser broadcast is untouched.
    expect(subscriptionFindMany).toHaveBeenCalledWith({
      take: 1000,
      where: undefined,
    });
    expect(result.sent).toBe(1);
  });

  it("keeps breaking alerts exempt even when addressed to a quiet reader", async () => {
    userFindMany.mockResolvedValue([recipient("quiet-reader", QUIET)]);

    const result = await sendPushNotifications(
      "Breaking News",
      "Body",
      "/article/1",
      { category: "breaking", userId: "quiet-reader" }
    );

    expect(userFindMany).not.toHaveBeenCalled();
    expect(sendNotification).toHaveBeenCalledTimes(1);
    expect(sendNativePush).toHaveBeenCalledTimes(1);
    expect(sendNativePush.mock.calls[0]![1]).toEqual({
      userId: "quiet-reader",
      userIds: undefined,
    });
    expect(result.sent).toBe(1);
  });

  it("does not gate broadcasts with no user ids", async () => {
    const result = await sendPushNotifications(
      "Salone Daily update",
      "Body",
      "/",
      { category: "announcement" }
    );

    expect(userFindMany).not.toHaveBeenCalled();
    expect(subscriptionFindMany).toHaveBeenCalledWith({
      take: 1000,
      where: undefined,
    });
    expect(sendNotification).toHaveBeenCalledTimes(1);
    expect(sendNativePush).toHaveBeenCalledTimes(1);
    expect(sendNativePush.mock.calls[0]![1]).toEqual({
      userId: undefined,
      userIds: undefined,
    });
    expect(result.sent).toBe(1);
  });

  it("gates a reader-scoped push whose category is omitted; only explicit breaking is exempt", async () => {
    userFindMany.mockResolvedValue([recipient("quiet-reader", QUIET)]);

    const result = await sendPushNotifications("Update", "Body", "/", {
      userId: "quiet-reader",
    });

    expect(result).toEqual({ sent: 0 });
    expect(sendNotification).not.toHaveBeenCalled();
    expect(sendNativePush).not.toHaveBeenCalled();
  });
});
