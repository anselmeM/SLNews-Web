import { afterEach, describe, expect, it, vi } from "vitest";

import { getStoreLinks, PLAY_STORE_FALLBACK } from "../store-links";

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("store links", () => {
  it("falls back to the Salone Daily Play listing", () => {
    vi.stubEnv("NEXT_PUBLIC_PLAY_STORE_URL", "");
    vi.stubEnv("NEXT_PUBLIC_APP_STORE_URL", "");

    expect(PLAY_STORE_FALLBACK).toBe(
      "https://play.google.com/store/apps/details?id=com.salonedaily.app",
    );
    expect(getStoreLinks()).toEqual({
      play: PLAY_STORE_FALLBACK,
      appStore: "",
    });
  });

  it("prefers configured store URLs when present", () => {
    vi.stubEnv(
      "NEXT_PUBLIC_PLAY_STORE_URL",
      "  https://play.google.com/store/apps/details?id=com.salonedaily.app&hl=en  ",
    );
    vi.stubEnv(
      "NEXT_PUBLIC_APP_STORE_URL",
      "https://apps.apple.com/us/app/salone-daily/id123",
    );

    expect(getStoreLinks()).toEqual({
      play: "https://play.google.com/store/apps/details?id=com.salonedaily.app&hl=en",
      appStore: "https://apps.apple.com/us/app/salone-daily/id123",
    });
  });
});
