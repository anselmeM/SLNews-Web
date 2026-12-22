import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { syncWorldNews } from "../sync-news-api";
import { db } from "@/lib/db";

vi.mock("@/lib/server-action-auth", () => ({
  requireAdminOrCron: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/lib/db", () => ({
  db: {
    category: { findUnique: vi.fn(), create: vi.fn() },
    article: { findFirst: vi.fn(), create: vi.fn(), update: vi.fn() },
    user: { findFirst: vi.fn(), create: vi.fn() },
  },
}));

vi.mock("@/lib/error-reporting", () => ({ reportError: vi.fn() }));

vi.mock("@/lib/logger", () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn() },
}));

describe("syncWorldNews", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("NEWS_API_KEY", "test-key");
    vi.mocked(db.user.findFirst).mockResolvedValue({ id: "bot" } as never);
    vi.mocked(db.category.findUnique).mockResolvedValue(null);
    vi.mocked(db.category.create).mockResolvedValue({
      id: "c1",
      name: "International",
    } as never);
    vi.mocked(db.article.findFirst).mockResolvedValue(null);
    vi.mocked(db.article.create).mockResolvedValue({ id: "a1" } as never);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.useRealTimers();
  });

  it("bounds every request with an abort signal and survives a hung call", async () => {
    const fetchMock = vi.fn((_url: string, init: RequestInit) => {
      expect(init.signal).toBeInstanceOf(AbortSignal);
      return Promise.reject(new DOMException("aborted", "AbortError"));
    });
    vi.stubGlobal("fetch", fetchMock);

    const result = await syncWorldNews();

    expect(result).toEqual({ success: true, count: 0 });
    // Every endpoint was tried, none could stop the run.
    expect(fetchMock).toHaveBeenCalledTimes(7);
  });

  it("stops retrying 429s before the cron deadline", async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn(
      async () => new Response("slow down", { status: 429 })
    );
    vi.stubGlobal("fetch", fetchMock);

    const promise = syncWorldNews();
    await vi.runAllTimersAsync();
    const result = await promise;

    // Unbounded would be 7 endpoints x (1 + 2 retries) = 21 requests.
    expect(fetchMock.mock.calls.length).toBeLessThan(21);
    expect(result).toMatchObject({ success: true, stopped: "deadline" });
  });

  it("ingests articles and reports a partial success count", async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            news: [
              {
                title: "World story",
                url: "https://example.test/world",
                description: "Something happened",
                published: "2026-12-01 10:00:00 +0000",
              },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        )
    );
    vi.stubGlobal("fetch", fetchMock);

    const promise = syncWorldNews();
    await vi.runAllTimersAsync();
    const result = await promise;

    expect(result.success).toBe(true);
    expect(result.count).toBe(7);
    expect(db.article.create).toHaveBeenCalledTimes(7);
  });
});
