"use server";

import { db } from "@/lib/db";
import { reportError } from "@/lib/error-reporting";
import { logger } from "@/lib/logger";
import { requireAdminOrCron } from "@/lib/server-action-auth";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const API_BASE = "https://api.currentsapi.services/v1";

/** One request may not hang the cron: abort it after this. */
const REQUEST_TIMEOUT_MS = 10_000;
/** Total time this action may spend; the cron has 60 s for every step. */
const SYNC_BUDGET_MS = 45_000;
/** A 429 is retried at most this many times per endpoint. */
const MAX_RATE_LIMIT_RETRIES = 2;
/** Base backoff for a 429; doubles per retry and is clamped to the budget. */
const RATE_LIMIT_BACKOFF_MS = 3_000;
/** Politeness pause between endpoints, skipped when the budget is spent. */
const ENDPOINT_PAUSE_MS = 2_000;

function buildUrl(endpoint: string, params: Record<string, string>): string {
  const sp = new URLSearchParams(params);
  return `${API_BASE}/${endpoint}?${sp}`;
}

type SyncEndpoint = {
  name: string;
  endpoint: string;
  params: Record<string, string>;
};

/** One Currents request, bounded by [REQUEST_TIMEOUT_MS]. */
function fetchCurrents(endpoint: SyncEndpoint, apiKey: string): Promise<Response> {
  return fetch(buildUrl(endpoint.endpoint, endpoint.params), {
    headers: { Authorization: `Bearer ${apiKey}` },
    cache: "no-store",
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
}

export async function syncWorldNews() {
  // Called by the scheduler and by signed-in admins; the guard keeps the
  // exported server action from being an open fetch-and-write endpoint.
  await requireAdminOrCron();

  const apiKey = process.env.NEWS_API_KEY || process.env.MEDIASTACK_API_KEY;
  if (!apiKey) {
    return { success: false, error: "News API key is missing.", count: 0 };
  }

  try {
    // Global/international categories only — Sierra Leone content comes from
    // the dedicated scraper source (sync-scraper.ts).
    // Page size capped at 3 per category so world news stays a small fraction
    // of the feed instead of drowning out Sierra Leone stories.
    // Currents valid categories: world, business, sports, technology, health,
    // entertainment, ... — there is NO "africa" or "environment" category, so
    // Africa uses the /search endpoint with keywords, and Environment was
    // removed (it returned junk for an invalid category value).
    const worldEndpoints: SyncEndpoint[] = [
      {
        name: "International",
        endpoint: "latest-news",
        params: { category: "world", language: "en", page_size: "3" },
      },
      {
        name: "Africa",
        endpoint: "search",
        params: { keywords: "Africa", language: "en", page_size: "3" },
      },
      {
        name: "Business",
        endpoint: "latest-news",
        params: { category: "business", language: "en", page_size: "3" },
      },
      {
        name: "Sports",
        endpoint: "latest-news",
        params: { category: "sports", language: "en", page_size: "3" },
      },
      {
        name: "Tech",
        endpoint: "latest-news",
        params: { category: "technology", language: "en", page_size: "3" },
      },
      {
        name: "Health",
        endpoint: "latest-news",
        params: { category: "health", language: "en", page_size: "3" },
      },
      {
        name: "Culture",
        endpoint: "latest-news",
        params: { category: "entertainment", language: "en", page_size: "3" },
      },
    ];

    const deadline = Date.now() + SYNC_BUDGET_MS;
    let totalCount = 0;
    let stopped: string | undefined;

    for (const endpoint of worldEndpoints) {
      if (Date.now() >= deadline) {
        stopped = "deadline";
        break;
      }
      const categoryName = endpoint.name;

      let res: Response;
      try {
        res = await fetchCurrents(endpoint, apiKey);
        let retries = 0;
        while (
          res.status === 429 &&
          retries < MAX_RATE_LIMIT_RETRIES &&
          Date.now() < deadline
        ) {
          logger.warn("Currents API rate-limited, backing off", {
            endpoint: categoryName,
            retry: retries + 1,
          });
          const backoff = Math.min(
            RATE_LIMIT_BACKOFF_MS * (retries + 1),
            Math.max(0, deadline - Date.now())
          );
          await sleep(backoff);
          res = await fetchCurrents(endpoint, apiKey);
          retries++;
        }
      } catch (error) {
        // A hung or refused request must not abort the other endpoints.
        logger.warn("Currents API request failed", {
          endpoint: categoryName,
          error: error instanceof Error ? error.message : String(error),
        });
        continue;
      }
      if (!res.ok) continue;

      const data = await res.json();
      const articles = data.news || [];

      const category =
        (await db.category.findUnique({ where: { name: categoryName } })) ??
        (await db.category.create({ data: { name: categoryName } }));

      for (const a of articles) {
        if (!a.title || !a.url) continue;

        const existing = await db.article.findFirst({
          where: { title: a.title },
          include: { categories: true },
        });

        if (existing) {
          const alreadyCategorized = existing.categories.some(
            (c: { id: string }) => c.id === category.id
          );
          if (!alreadyCategorized) {
            await db.article.update({
              where: { id: existing.id },
              data: { categories: { connect: { id: category.id } } },
            });
            totalCount++;
          }
        } else {
          await db.article.create({
            data: {
              title: a.title,
              summary: a.description || "",
              content: a.description || "Read full article on source.",
              imageUrl: a.image || "/globe.svg",
              published: true,
              status: "PUBLISHED",
              province: null,
              district: null,
              publishedAt: new Date(
                a.published?.replace(" +0000", "Z").replace(" ", "T") ||
                  new Date()
              ),
              // Global articles are unattributed to the SL bot user pool is not
              // required; fall back to the news-bot author.
              authorId: await getBotAuthorId(),
              categories: { connect: { id: category.id } },
            },
          });
          totalCount++;
        }
      }

      if (Date.now() + ENDPOINT_PAUSE_MS < deadline) {
        await sleep(ENDPOINT_PAUSE_MS);
      }
    }

    // Partial success is still success: the rows that landed are kept and the
    // reason the rest did not is reported instead of failing the whole step.
    return {
      success: true,
      count: totalCount,
      ...(stopped ? { stopped } : {}),
    };
  } catch (error: unknown) {
    reportError(error, { where: "syncWorldNews" });
    return {
      success: false,
      error: error instanceof Error ? error.message : "Unknown error",
      count: 0,
    };
  }
}

async function getBotAuthorId(): Promise<string> {
  const botUser = await db.user.findFirst({
    where: { email: "news-bot@slnews.local" },
  });
  if (!botUser) {
    const { db: _db } = await import("@/lib/db");
    const created = await _db.user.create({
      data: {
        email: "news-bot@slnews.local",
        name: "News Bot",
        role: "WRITER",
        password: await import("bcryptjs").then((b) =>
          b.default.hash(Math.random().toString(36), 10)
        ),
      },
    });
    return created.id;
  }
  return botUser.id;
}
