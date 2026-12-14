import { prismaAdapter } from "@better-auth/prisma-adapter";
import { betterAuth as createBetterAuth } from "better-auth";
import { nextCookies } from "better-auth/next-js";
import { bearer, jwt } from "better-auth/plugins";
import { db } from "@/lib/db";

/**
 * Better Auth server instance for the Next.js app, web sessions, and mobile APIs.
 *
 * - Web sessions use Better Auth's cookies (`nextCookies()` makes server actions
 *   able to set them).
 * - Mobile sign-in uses the bearer plugin and receives the opaque session token
 *   in `set-auth-token`. The app then exchanges it for a short-lived JWT from
 *   `/api/auth/token`; sync, account deletion, device registration and the
 *   scraper verify that JWT through the JWT plugin's JWKS endpoint.
 *
 * The auth tables are deliberately named `BetterAuth*` so they cannot collide
 * with the app's existing Auth.js-era `User`/`Account`/`Session` tables. The
 * app `User` row remains the owner of reader state and is matched by email in
 * the `src/auth.ts` bridge.
 */
const previewUrl =
  process.env.VERCEL_ENV === "preview" && process.env.VERCEL_URL
    ? `https://${process.env.VERCEL_URL}`
    : undefined;
const configuredBaseUrl = process.env.BETTER_AUTH_URL?.trim() || previewUrl;
const baseURL = (configuredBaseUrl || "http://localhost:3000").replace(/\/+$/, "");

if (process.env.NODE_ENV === "production" && !configuredBaseUrl) {
  throw new Error("BETTER_AUTH_URL is required in production.");
}

const configuredOrigins = (process.env.BETTER_AUTH_TRUSTED_ORIGINS ?? "")
  .split(",")
  .map((origin) => origin.trim())
  .filter(Boolean);

const trustedOrigins = Array.from(
  new Set([
    baseURL,
    "salonedaily://",
    "https://salonedaily.sl",
    "https://www.salonedaily.sl",
    "https://sl-news.vercel.app",
    ...configuredOrigins,
  ])
);

const jwtIssuer = baseURL;
const jwtAudience = baseURL;

export const auth = createBetterAuth({
  baseURL,
  trustedOrigins,
  database: prismaAdapter(db, { provider: "postgresql" }),
  emailAndPassword: {
    enabled: true,
    minPasswordLength: 8,
    autoSignIn: true,
  },
  user: { modelName: "BetterAuthUser" },
  session: { modelName: "BetterAuthSession" },
  account: { modelName: "BetterAuthAccount" },
  verification: { modelName: "BetterAuthVerification" },
  plugins: [
    bearer(),
    jwt({
      jwt: {
        issuer: jwtIssuer,
        audience: jwtAudience,
        expirationTime: "15m",
      },
      schema: {
        jwks: { modelName: "BetterAuthJwks" },
      },
    }),
    nextCookies(),
  ],
});
