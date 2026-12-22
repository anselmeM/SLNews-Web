import { beforeEach, describe, expect, it, vi } from "vitest";
import { DELETE } from "../route";
import { db } from "@/lib/db";
import { resolveMobileUser } from "@/lib/mobile-sync/resolve-mobile-user";
import { checkDbRateLimit, getClientIp } from "@/lib/rate-limiter";

vi.mock("@/lib/db", () => ({
  db: {
    $transaction: vi.fn(),
    user: { findFirst: vi.fn(), create: vi.fn(), deleteMany: vi.fn() },
    mobileBookmark: { deleteMany: vi.fn() },
    mobileReaction: { deleteMany: vi.fn() },
    mobileFollow: { deleteMany: vi.fn() },
    mobileDevice: { deleteMany: vi.fn() },
    pushSubscription: { deleteMany: vi.fn() },
    article: { updateMany: vi.fn() },
    betterAuthUser: { deleteMany: vi.fn() },
  },
}));

vi.mock("@/lib/mobile-sync/resolve-mobile-user", () => ({
  resolveMobileUser: vi.fn(),
}));

vi.mock("@/lib/rate-limiter", () => ({
  checkDbRateLimit: vi.fn(),
  getClientIp: vi.fn(() => "203.0.113.7"),
}));

vi.mock("@/lib/error-reporting", () => ({ reportError: vi.fn() }));

const USER_ID = "user_1";
const AUTH_ID = "ba_user_1";

function request(): Request {
  return new Request("http://localhost/api/mobile/v1/account", {
    method: "DELETE",
    headers: { authorization: "Bearer session.jwt" },
  });
}

function signedIn(): void {
  vi.mocked(resolveMobileUser).mockResolvedValue({
    id: USER_ID,
    authUserId: AUTH_ID,
    email: "reader@example.com",
    name: "Reader",
    image: null,
    role: "USER",
  } as never);
  vi.mocked(checkDbRateLimit).mockResolvedValue({
    allowed: true,
    remaining: 4,
    retryAfter: 0,
  } as never);
}

describe("/api/mobile/v1/account DELETE", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    signedIn();
    vi.mocked(db.user.findFirst).mockResolvedValue({ id: "bot_1" } as never);
    vi.mocked(db.$transaction).mockResolvedValue([] as never);
  });

  it("rejects an unauthenticated request", async () => {
    vi.mocked(resolveMobileUser).mockResolvedValue(null);

    const response = await DELETE(request());

    expect(response.status).toBe(401);
    expect(db.$transaction).not.toHaveBeenCalled();
  });

  it("answers 429 above the rate limit", async () => {
    vi.mocked(checkDbRateLimit).mockResolvedValue({
      allowed: false,
      remaining: 0,
      retryAfter: 30,
    } as never);

    const response = await DELETE(request());

    expect(response.status).toBe(429);
    expect(response.headers.get("Retry-After")).toBe("30");
    expect(db.$transaction).not.toHaveBeenCalled();
  });

  it("deletes app rows, the app User and the Better Auth identity in one transaction", async () => {
    const response = await DELETE(request());

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ ok: true, deleted: true });
    expect(db.mobileBookmark.deleteMany).toHaveBeenCalledWith({
      where: { userId: USER_ID },
    });
    expect(db.mobileReaction.deleteMany).toHaveBeenCalledWith({
      where: { userId: USER_ID },
    });
    expect(db.mobileFollow.deleteMany).toHaveBeenCalledWith({
      where: { userId: USER_ID },
    });
    expect(db.mobileDevice.deleteMany).toHaveBeenCalledWith({
      where: { userId: USER_ID },
    });
    expect(db.pushSubscription.deleteMany).toHaveBeenCalledWith({
      where: { userId: USER_ID },
    });
    expect(db.user.deleteMany).toHaveBeenCalledWith({ where: { id: USER_ID } });
    expect(db.betterAuthUser.deleteMany).toHaveBeenCalledWith({
      where: { id: AUTH_ID },
    });
    expect(db.$transaction).toHaveBeenCalledTimes(1);
    expect(vi.mocked(db.$transaction).mock.calls[0]?.[0]).toHaveLength(8);
  });

  it("hands an author's articles to the desk before deleting the account", async () => {
    await DELETE(request());

    expect(db.article.updateMany).toHaveBeenCalledWith({
      where: { authorId: USER_ID },
      data: { authorId: "bot_1" },
    });
  });

  it("creates the desk author when it does not exist yet", async () => {
    vi.mocked(db.user.findFirst).mockResolvedValue(null);
    vi.mocked(db.user.create).mockResolvedValue({ id: "new_bot" } as never);

    const response = await DELETE(request());

    expect(response.status).toBe(200);
    expect(db.article.updateMany).toHaveBeenCalledWith({
      where: { authorId: USER_ID },
      data: { authorId: "new_bot" },
    });
  });

  it("hashes the request-derived rate-limit bucket key", async () => {
    await DELETE(request());
    await DELETE(request());

    const [first, second] = vi
      .mocked(checkDbRateLimit)
      .mock.calls.map(([key]) => key);

    // The bucket key goes to the database layer: it must be an opaque digest,
    // never the raw user id or client-controlled header value.
    expect(first).toMatch(/^mobile-account-delete:[0-9a-f]{64}$/);
    expect(first).not.toContain(USER_ID);
    expect(first).not.toContain("203.0.113.7");

    // Same reader and IP stay in one bucket.
    expect(second).toBe(first);
  });

  it("gives a different bucket per reader and per client IP", async () => {
    await DELETE(request());
    const base = vi.mocked(checkDbRateLimit).mock.calls[0]?.[0];

    vi.mocked(getClientIp).mockReturnValueOnce("198.51.100.9");
    await DELETE(request());
    const otherIp = vi.mocked(checkDbRateLimit).mock.calls[1]?.[0];

    vi.mocked(resolveMobileUser).mockResolvedValueOnce({
      id: "user_2",
      email: null,
      name: null,
      image: null,
      role: "USER",
    } as never);
    await DELETE(request());
    const otherReader = vi.mocked(checkDbRateLimit).mock.calls[2]?.[0];

    expect(otherIp).not.toBe(base);
    expect(otherReader).not.toBe(base);
  });

  it("returns 500 and leaves the transaction to roll back when deletion fails", async () => {
    vi.mocked(db.$transaction).mockRejectedValue(new Error("db down"));

    const response = await DELETE(request());

    expect(response.status).toBe(500);
    await expect(response.json()).resolves.toMatchObject({
      error: expect.stringContaining("Could not delete your data"),
    });
  });

});
