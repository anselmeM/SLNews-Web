import { afterEach, describe, expect, it, vi } from "vitest";
import { PROHIBITED_AD_CATEGORIES } from "./sponsorship-policy";
import {
  SPONSORSHIP_PLACEMENTS,
  SPONSORSHIP_SLOT_CAPACITY,
  isApprovedCreativeUrl,
  isPlacement,
  parseSponsorshipInput,
} from "./sponsorship-validation";

const valid = {
  placement: "news_stream",
  adCategory: "telecom",
  advertiser: "Orange SL",
  headline: "SCAN AND SAVE",
  body: "Every top-up this month",
  ctaLabel: "View more",
  ctaUrl: "https://example.com/offer",
};

describe("sponsorship placements and slots", () => {
  it("keeps feed for For You and adds news_stream without removing legacy slots", () => {
    expect(SPONSORSHIP_PLACEMENTS).toEqual([
      "feed",
      "news_stream",
      "sports_stream",
      "article_end",
    ]);
    expect(isPlacement("feed")).toBe(true);
    expect(isPlacement("news_stream")).toBe(true);
    expect(isPlacement("sports_stream")).toBe(true);
    expect(isPlacement("article_end")).toBe(true);
    expect(isPlacement("sidebar")).toBe(false);
  });

  it("declares the server-selected slot capacity", () => {
    expect(SPONSORSHIP_SLOT_CAPACITY).toEqual({
      feed: 2,
      news_stream: 1,
      sports_stream: 1,
      article_end: 1,
    });
  });

  it("accepts a news_stream campaign with an allowed category", () => {
    const parsed = parseSponsorshipInput(valid);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.value.placement).toBe("news_stream");
      expect(parsed.value.adCategory).toBe("telecom");
    }
  });

  it("accepts the legacy feed placement", () => {
    const parsed = parseSponsorshipInput({ ...valid, placement: "feed" });
    expect(parsed.ok).toBe(true);
  });

  it("requires an ad category for every new campaign", () => {
    const withoutCategory: Record<string, unknown> = { ...valid };
    delete withoutCategory.adCategory;
    const parsed = parseSponsorshipInput(withoutCategory);
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) {
      expect(parsed.errors.join(" ")).toMatch(/ad category is required/i);
    }
  });

  it("rejects prohibited categories with a clear policy error", () => {
    for (const adCategory of PROHIBITED_AD_CATEGORIES) {
      const parsed = parseSponsorshipInput({ ...valid, adCategory });
      expect(parsed.ok).toBe(false);
      if (!parsed.ok) {
        const message = parsed.errors.join(" ");
        expect(message).toMatch(/prohibited ad category/i);
        expect(message).toContain(adCategory);
      }
    }
  });

  it("rejects an unknown category", () => {
    const parsed = parseSponsorshipInput({ ...valid, adCategory: "sidebar" });
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) {
      expect(parsed.errors.join(" ")).toMatch(/valid ad category/i);
    }
  });

  it("still validates the rest of the payload", () => {
    const parsed = parseSponsorshipInput({
      ...valid,
      ctaUrl: "/relative",
      headline: "x".repeat(41),
    });
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) expect(parsed.errors.length).toBeGreaterThanOrEqual(2);
  });
});

describe("creative URL allow-list", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("rejects an arbitrary https host", () => {
    expect(isApprovedCreativeUrl("https://evil.example/x.jpg")).toBe(false);
  });

  it("rejects the creative proxy path on a foreign host", () => {
    expect(
      isApprovedCreativeUrl(
        "https://evil.example/api/mobile/v1/creative?path=sponsorships/x.jpg"
      )
    ).toBe(false);
  });

  it("accepts the creative proxy on our own origin only", () => {
    vi.stubEnv("NEXT_PUBLIC_SITE_URL", "https://slnews.sl");
    expect(
      isApprovedCreativeUrl(
        "https://slnews.sl/api/mobile/v1/creative?path=sponsorships/x.jpg"
      )
    ).toBe(true);
    expect(
      isApprovedCreativeUrl(
        "https://slnews.sl/api/mobile/v1/creative?path=secrets/x.jpg"
      )
    ).toBe(false);
  });

  it("pins Blob URLs to our store when its id is configured", () => {
    expect(
      isApprovedCreativeUrl(
        "https://other-store.public.blob.vercel-storage.com/x.jpg"
      )
    ).toBe(true);

    vi.stubEnv("BLOB_STORE_ID", "our-store");

    expect(
      isApprovedCreativeUrl(
        "https://other-store.public.blob.vercel-storage.com/x.jpg"
      )
    ).toBe(false);
    expect(
      isApprovedCreativeUrl(
        "https://our-store.public.blob.vercel-storage.com/x.jpg"
      )
    ).toBe(true);
  });
});
