import type { MetadataRoute } from "next";

export default function robots(): MetadataRoute.Robots {
  const baseUrl = process.env.NEXT_PUBLIC_SITE_URL || "https://slnews.sl";

  return {
    rules: [
      {
        userAgent: "*",
        allow: [
          "/",
          "/download",
          "/features",
          "/faq",
          "/privacy",
          "/terms",
          "/delete-account",
        ],
        disallow: [
          "/api/",
          "/dashboard/",
          "/profile/",
          "/forgot-password",
          "/reset-password",
          "/login",
          "/register",
        ],
      },
    ],
    sitemap: `${baseUrl}/sitemap.xml`,
  };
}
