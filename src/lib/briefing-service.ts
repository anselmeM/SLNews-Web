import { sendPushNotifications } from "@/app/actions/push-actions";
import { db } from "@/lib/db";
import { buildPersonalizedDigest } from "@/lib/digest-generator";
import { fetchMixedHomeFeed } from "@/lib/news-service";
import {
  claimDigestRun,
  finishDigestRun,
  releaseDigestRun,
} from "@/lib/push/digest-claim";

export function formatMorningBriefingPayload(
  digest: {
    leadStory?: { title: string } | null;
    topicStories?: unknown[];
    regionalStories?: unknown[];
    quickBriefs?: unknown[];
    totalReadTimeMinutes?: number;
  },
  user?: {
    name?: string | null;
    preferredTopics?: string[];
  },
  now: Date = new Date()
) {
  let title = "🌅 Your Morning Briefing";
  if (user?.preferredTopics && user.preferredTopics.length > 0) {
    title = `🌅 ${user.preferredTopics[0]} & Morning Brief`;
  }

  const leadTitle = digest.leadStory?.title || "Today's top stories are ready";
  const moreCount =
    (digest.topicStories?.length || 0) +
    (digest.regionalStories?.length || 0) +
    (digest.quickBriefs?.length || 0);

  const body = `${leadTitle}${
    moreCount > 0 ? ` (+${moreCount} stories)` : ""
  } — ${digest.totalReadTimeMinutes || 3} min read on Salone Daily.`;

  const todayStr = now.toISOString().slice(0, 10);

  return {
    title,
    body,
    url: "/digest",
    tag: `slnews-morning-briefing-${todayStr}`,
    actions: [{ action: "open", title: "Listen / Read" }],
  };
}

export async function sendMorningBriefing(now: Date = new Date()): Promise<{
  sent: number;
  skipped?: string;
  error?: string;
}> {
  const users = await db.user.findMany({
    where: { dailyBriefing: true },
    select: { id: true, name: true, preferredTopics: true },
  });

  // Opt-in only. There used to be a broadcast fallback when nobody had
  // subscribed; it ignored the reader's cadence and quiet hours, so it reached
  // people who had deliberately turned the briefing off. No subscribers means
  // no briefing.
  if (users.length === 0) {
    return { sent: 0, error: "briefing skipped: no subscribers" };
  }

  let articles;
  try {
    articles = await fetchMixedHomeFeed(25);
  } catch {
    return { sent: 0, error: "briefing skipped: could not load articles" };
  }
  if (!articles || articles.length === 0) {
    return { sent: 0, error: "briefing skipped: no articles" };
  }

  // One briefing per UTC day. The DigestRun row is the claim, so a cron retry or
  // a manual trigger cannot deliver the same morning twice; the `briefing:`
  // prefix keeps it independent of the follow digest's own daily claim.
  const day = `briefing:${now.toISOString().slice(0, 10)}`;
  const claim = await claimDigestRun(day, now);
  if (!claim.ok) return { sent: 0, skipped: claim.reason };

  let totalSent = 0;
  try {
    for (const user of users) {
      const digest = buildPersonalizedDigest({
        userName: user.name,
        preferredTopics: user.preferredTopics,
        articles,
      });

      if (!digest.leadStory) continue;

      const payload = formatMorningBriefingPayload(digest, user, now);
      const result = await sendPushNotifications(
        payload.title,
        payload.body,
        payload.url,
        {
          userId: user.id,
          tag: payload.tag,
          actions: payload.actions,
          category: "briefing",
        }
      );
      totalSent += result.sent + (result.native?.sent ?? 0);
    }
  } catch (error) {
    await releaseDigestRun(day);
    throw error;
  }

  if (totalSent > 0) {
    await finishDigestRun(day, users.length);
  } else {
    // Nothing reached a device: keep the day open so the next run retries.
    await releaseDigestRun(day);
  }

  return { sent: totalSent };
}
