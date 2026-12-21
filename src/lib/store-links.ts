export const PLAY_STORE_FALLBACK =
  "https://play.google.com/store/apps/details?id=com.slnews.mobile";

export function getStoreLinks() {
  return {
    play: process.env.NEXT_PUBLIC_PLAY_STORE_URL?.trim() || PLAY_STORE_FALLBACK,
    appStore: process.env.NEXT_PUBLIC_APP_STORE_URL?.trim() || "",
  };
}
