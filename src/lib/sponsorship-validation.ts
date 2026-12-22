import {
  validateAdCategory,
  type AdCategoryValue,
} from "@/lib/sponsorship-policy";

/**
 * Renderable placements. Keep aligned with the Flutter AdPlacement enum.
 *
 * `feed` is the For You surface; `news_stream` is the separate News surface so
 * the two no longer compete for the same two feed slots. `sports_stream` and
 * `article_end` remain singleton placements.
 */
export const SPONSORSHIP_PLACEMENTS = [
  "feed",
  "news_stream",
  "sports_stream",
  "article_end",
] as const;

export type SponsorshipPlacementValue = (typeof SPONSORSHIP_PLACEMENTS)[number];

/**
 * How many units the server returns for a placement. The app renders exactly
 * the returned list in order, so this is the selection contract: `feed` gets at
 * most two rotated units, and every other placement gets at most one (the first
 * unit in the rotated list). The app must not pick from a larger list.
 */
export const SPONSORSHIP_SLOT_CAPACITY: Record<
  SponsorshipPlacementValue,
  number
> = {
  feed: 2,
  news_stream: 1,
  sports_stream: 1,
  article_end: 1,
};

export function slotCapacity(placement: SponsorshipPlacementValue): number {
  return SPONSORSHIP_SLOT_CAPACITY[placement];
}

export const SPONSORSHIP_LIMITS = {
  advertiser: 80,
  headline: 40,
  body: 80,
  ctaLabel: 18,
  ctaUrl: 500,
  imageUrl: 500,
  assetLabel: 20,
  disclosure: 120,
  altText: 120,
  maxPriority: 1000,
  maxWeight: 100,
  maxImpressionCap: 10_000_000,
} as const;

export type SponsorshipInput = {
  placement: SponsorshipPlacementValue;
  /** Ad policy category. Required for new/edited campaigns; see sponsorship-policy. */
  adCategory: AdCategoryValue;
  advertiser: string;
  headline: string;
  body: string;
  ctaLabel: string;
  ctaUrl: string;
  brandHex: string;
  brandAccentHex: string;
  assetLabel?: string;
  disclosure?: string;
  imageUrl?: string;
  altText?: string;
  startsAt?: Date;
  endsAt?: Date;
  priority: number;
  weight: number;
  maxImpressions?: number;
  dailyImpressionCap?: number;
};

export type SponsorshipParseResult =
  | { ok: true; value: SponsorshipInput }
  | { ok: false; errors: string[] };

const HEX = /^#[0-9a-fA-F]{6}$/;

export function isPlacement(value: unknown): value is SponsorshipPlacementValue {
  return (
    typeof value === "string" &&
    (SPONSORSHIP_PLACEMENTS as readonly string[]).includes(value)
  );
}

function str(body: Record<string, unknown>, key: string): string {
  const value = body[key];
  return typeof value === "string" ? value.trim() : "";
}

function optionalStr(
  body: Record<string, unknown>,
  key: string
): string | undefined {
  const value = str(body, key);
  return value.length > 0 ? value : undefined;
}

function dateValue(
  body: Record<string, unknown>,
  key: string
): Date | undefined | null {
  const raw = str(body, key);
  if (!raw) return undefined;
  const parsed = new Date(raw);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function intValue(
  body: Record<string, unknown>,
  key: string
): number | undefined | null {
  const raw = body[key];
  if (raw === undefined || raw === null || raw === "") return undefined;
  const parsed =
    typeof raw === "number" ? raw : Number.parseInt(String(raw), 10);
  return Number.isFinite(parsed) ? Math.trunc(parsed) : null;
}

/**
 * Accepts Vercel Blob URLs and our own private-store proxy only. Allowing any
 * HTTPS host would turn a sold ad into a third-party tracking pixel with the
 * reader's IP and user agent.
 */
export function isApprovedCreativeUrl(raw: string): boolean {
  try {
    const url = new URL(raw);
    if (url.protocol !== "https:") return false;
    if (url.username || url.password) return false;
    if (url.pathname === "/api/mobile/v1/creative") {
      // The proxy path alone proves nothing: require our own origin, and only
      // for paths the upload flow creates.
      if (!ownCreativeHosts().includes(url.hostname.toLowerCase())) return false;
      return (url.searchParams.get("path") ?? "").startsWith("sponsorships/");
    }
    if (url.hostname.endsWith(".public.blob.vercel-storage.com")) {
      // Any Vercel Blob store resolves to this suffix. Pin to ours when its id
      // is configured, so a pasted URL cannot point at someone else's store.
      const storeId = process.env.BLOB_STORE_ID?.trim();
      return storeId
        ? url.hostname.toLowerCase() ===
            `${storeId.toLowerCase()}.public.blob.vercel-storage.com`
        : true;
    }
    const configured = (process.env.CREATIVE_ALLOWED_HOSTS ?? "")
      .split(",")
      .map((host) => host.trim().toLowerCase())
      .filter(Boolean);
    return configured.includes(url.hostname.toLowerCase());
  } catch {
    return false;
  }
}

/** Hosts that may serve our own creative proxy. */
function ownCreativeHosts(): string[] {
  const hosts = new Set<string>(["sl-news.vercel.app"]);
  for (const raw of [process.env.NEXT_PUBLIC_SITE_URL, process.env.VERCEL_URL]) {
    const value = raw?.trim();
    if (!value) continue;
    try {
      hosts.add(
        new URL(value.includes("://") ? value : `https://${value}`).hostname
          .toLowerCase()
      );
    } catch {
      // A malformed env host adds nothing.
    }
  }
  return [...hosts];
}

function validHttpUrl(raw: string): boolean {
  try {
    const url = new URL(raw);
    return (
      (url.protocol === "http:" || url.protocol === "https:") &&
      url.hostname.length > 0 &&
      url.username === "" &&
      url.password === ""
    );
  } catch {
    return false;
  }
}

/**
 * Validates a sponsorship payload for the mobile/admin APIs.
 *
 * The admin form has its own FormData parser, but both paths must enforce the
 * same limits; this function is the server-side source of truth.
 */
export function parseSponsorshipInput(
  body: Record<string, unknown>
): SponsorshipParseResult {
  const errors: string[] = [];
  const placement = str(body, "placement");
  const adCategory = validateAdCategory(body.adCategory);
  const advertiser = str(body, "advertiser");
  const headline = str(body, "headline");
  const bodyCopy = str(body, "body");
  const ctaLabel = str(body, "ctaLabel");
  const ctaUrl = str(body, "ctaUrl");
  const brandHex = str(body, "brandHex") || "#0B6FD1";
  const brandAccentHex = str(body, "brandAccentHex") || "#2E9BF5";
  const imageUrl = optionalStr(body, "imageUrl");

  if (!isPlacement(placement)) {
    errors.push("Choose a valid placement.");
  }
  if (!adCategory.ok) {
    errors.push(adCategory.error);
  }
  if (!advertiser || advertiser.length > SPONSORSHIP_LIMITS.advertiser) {
    errors.push(
      `Advertiser is required (max ${SPONSORSHIP_LIMITS.advertiser} chars).`
    );
  }
  if (!headline || headline.length > SPONSORSHIP_LIMITS.headline) {
    errors.push(
      `Headline is required (max ${SPONSORSHIP_LIMITS.headline} chars).`
    );
  }
  if (!bodyCopy || bodyCopy.length > SPONSORSHIP_LIMITS.body) {
    errors.push(`Body is required (max ${SPONSORSHIP_LIMITS.body} chars).`);
  }
  if (!ctaLabel || ctaLabel.length > SPONSORSHIP_LIMITS.ctaLabel) {
    errors.push(
      `CTA label is required (max ${SPONSORSHIP_LIMITS.ctaLabel} chars).`
    );
  }
  if (
    !ctaUrl ||
    ctaUrl.length > SPONSORSHIP_LIMITS.ctaUrl ||
    !validHttpUrl(ctaUrl)
  ) {
    errors.push("CTA URL must be an absolute http(s) URL without credentials.");
  }
  if (imageUrl) {
    if (imageUrl.length > SPONSORSHIP_LIMITS.imageUrl) {
      errors.push("Image URL is too long.");
    } else if (!isApprovedCreativeUrl(imageUrl)) {
      errors.push(
        "Image URL must be an approved Vercel Blob or creative-proxy https URL."
      );
    }
    if (!optionalStr(body, "altText")) {
      errors.push("Alt text is required when a creative image is supplied.");
    }
  }
  if (!HEX.test(brandHex) || !HEX.test(brandAccentHex)) {
    errors.push("Brand colours must be #RRGGBB hex values.");
  }

  const startsAt = dateValue(body, "startsAt");
  const endsAt = dateValue(body, "endsAt");
  if (startsAt === null) errors.push("Starts must be a valid date.");
  if (endsAt === null) errors.push("Ends must be a valid date.");
  if (startsAt instanceof Date && endsAt instanceof Date && endsAt <= startsAt) {
    errors.push("End must be after start.");
  }

  const priority = intValue(body, "priority") ?? 0;
  const weight = intValue(body, "weight") ?? 1;
  const maxImpressions = intValue(body, "maxImpressions");
  const dailyImpressionCap = intValue(body, "dailyImpressionCap");
  if (
    priority < 0 ||
    priority > SPONSORSHIP_LIMITS.maxPriority ||
    weight < 1 ||
    weight > SPONSORSHIP_LIMITS.maxWeight
  ) {
    errors.push("Priority/weight are out of range.");
  }
  for (const cap of [maxImpressions, dailyImpressionCap]) {
    if (cap !== undefined && (cap === null || cap < 0)) {
      errors.push("Delivery caps must be positive integers.");
    }
    if (cap !== undefined && cap !== null && cap > SPONSORSHIP_LIMITS.maxImpressionCap) {
      errors.push("Delivery cap is too large.");
    }
  }

  if (errors.length > 0) return { ok: false, errors };

  return {
    ok: true,
    value: {
      placement: placement as SponsorshipPlacementValue,
      adCategory: adCategory.ok ? adCategory.value : "other",
      advertiser,
      headline,
      body: bodyCopy,
      ctaLabel,
      ctaUrl,
      brandHex,
      brandAccentHex,
      assetLabel: optionalStr(body, "assetLabel"),
      disclosure: optionalStr(body, "disclosure"),
      imageUrl,
      altText: optionalStr(body, "altText"),
      startsAt: startsAt instanceof Date ? startsAt : undefined,
      endsAt: endsAt instanceof Date ? endsAt : undefined,
      priority,
      weight,
      maxImpressions: maxImpressions ?? undefined,
      dailyImpressionCap: dailyImpressionCap ?? undefined,
    },
  };
}

export function asDatabasePlacement(
  placement: SponsorshipPlacementValue
): string {
  return placement;
}
