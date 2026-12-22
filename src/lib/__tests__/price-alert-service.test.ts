import { beforeEach, describe, expect, it, vi } from "vitest";

const alertFindMany = vi.fn();
const alertUpdateMany = vi.fn();
const priceFindMany = vi.fn();
const sendPushNotifications = vi.fn();

vi.mock("@/lib/db", () => ({
  db: {
    priceAlert: {
      findMany: (...args: unknown[]) => alertFindMany(...args),
      updateMany: (...args: unknown[]) => alertUpdateMany(...args),
    },
    marketPrice: {
      findMany: (...args: unknown[]) => priceFindMany(...args),
    },
  },
}));

vi.mock("@/app/actions/push-actions", () => ({
  sendPushNotifications: (...args: unknown[]) => sendPushNotifications(...args),
}));

const { processPriceAlerts } = await import("../price-alert-service");

const priceAt = new Date("2026-12-01T10:00:00Z");
const later = new Date("2026-12-01T11:00:00Z");

function alert(overrides: Record<string, unknown> = {}) {
  return {
    id: "alert-1",
    userId: "user-1",
    commodity: "Rice",
    market: "Freetown Central",
    lastNotifiedAt: null,
    ...overrides,
  };
}

describe("processPriceAlerts", () => {
  beforeEach(() => {
    alertFindMany.mockReset();
    alertUpdateMany.mockReset();
    alertUpdateMany.mockResolvedValue({ count: 0 });
    priceFindMany.mockReset();
    priceFindMany.mockResolvedValue([
      {
        commodity: "Rice",
        market: "Freetown Central",
        price: 850,
        trend: "up",
        trendPct: 1,
        updatedAt: priceAt,
      },
    ]);
    sendPushNotifications.mockReset();
    sendPushNotifications.mockResolvedValue({ sent: 1 });
  });

  it("does not alert when the price has not changed since the last one", async () => {
    alertFindMany.mockResolvedValue([alert({ lastNotifiedAt: later })]);

    const result = await processPriceAlerts();

    expect(result).toEqual({ notified: 0, hits: 0 });
    expect(sendPushNotifications).not.toHaveBeenCalled();
    expect(alertUpdateMany).not.toHaveBeenCalled();
  });

  it("does not mark an alert whose delivery failed", async () => {
    alertFindMany.mockResolvedValue([alert()]);
    sendPushNotifications.mockResolvedValue({ sent: 0 });

    const result = await processPriceAlerts();

    expect(result.hits).toBe(1);
    expect(result.notified).toBe(0);
    expect(alertUpdateMany).not.toHaveBeenCalled();
  });

  it("marks an alert only after a successful delivery", async () => {
    alertFindMany.mockResolvedValue([alert()]);

    const result = await processPriceAlerts();

    expect(result.notified).toBe(1);
    expect(alertUpdateMany).toHaveBeenCalledWith({
      where: { id: { in: ["alert-1"] } },
      data: { lastNotifiedAt: expect.any(Date) },
    });
  });

  it("counts a native delivery as reached", async () => {
    alertFindMany.mockResolvedValue([alert()]);
    sendPushNotifications.mockResolvedValue({
      sent: 0,
      native: { sent: 1, failed: 0, invalid: 0 },
    });

    await processPriceAlerts();

    expect(alertUpdateMany).toHaveBeenCalledWith({
      where: { id: { in: ["alert-1"] } },
      data: { lastNotifiedAt: expect.any(Date) },
    });
  });

  it("marks only the alerts of the reader whose push went out", async () => {
    alertFindMany.mockResolvedValue([
      alert({ id: "alert-1", userId: "user-1" }),
      alert({ id: "alert-2", userId: "user-2" }),
    ]);
    sendPushNotifications
      .mockResolvedValueOnce({ sent: 1 })
      .mockResolvedValueOnce({ sent: 0 });

    await processPriceAlerts();

    expect(alertUpdateMany).toHaveBeenCalledTimes(1);
    expect(alertUpdateMany).toHaveBeenCalledWith({
      where: { id: { in: ["alert-1"] } },
      data: { lastNotifiedAt: expect.any(Date) },
    });
  });
});
