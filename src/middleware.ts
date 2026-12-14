import { getSessionCookie } from "better-auth/cookies";
import { NextResponse, type NextRequest } from "next/server";
import { buildCspHeader, generateNonce } from "@/lib/csp";

function isProtectedPath(pathname: string): boolean {
  return (
    pathname === "/dashboard" ||
    pathname.startsWith("/dashboard/") ||
    pathname === "/profile" ||
    pathname.startsWith("/profile/")
  );
}

const ADMIN_COOKIE = "slnews_admin";
const ADMIN_LOGIN_PATH = "/admin/sponsorships/login";

/** Constant-time-ish hex comparison for the derived admin token. */
function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/**
 * Edge-compatible admin gate for every /admin page except the login form.
 * The cookie stores sha256("slnews-admin:<key>"), never the key itself.
 */
async function hasAdminCookie(req: NextRequest): Promise<boolean> {
  const key = process.env.SPONSORSHIP_ADMIN_KEY?.trim();
  if (!key) return false;
  const token = req.cookies.get(ADMIN_COOKIE)?.value ?? "";
  if (!token) return false;
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(`slnews-admin:${key}`)
  );
  const expected = Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
  return safeEqual(expected, token);
}

/** Attach the per-request policy to any middleware exit path. */
function withCsp(response: Response, csp: string): Response {
  response.headers.set("Content-Security-Policy", csp);
  return response;
}

/**
 * Forward headers to the App Router. The `Content-Security-Policy` request
 * header is what Next reads to put the nonce on its hydration scripts.
 */
function nextWithHeaders(csp: string, headers: Headers): NextResponse {
  const requestHeaders = new Headers(headers);
  requestHeaders.set("Content-Security-Policy", csp);
  const response = NextResponse.next({ request: { headers: requestHeaders } });
  response.headers.set("Content-Security-Policy", csp);
  return response;
}

export default async function middleware(req: NextRequest) {
  const nonce = generateNonce();
  const csp = buildCspHeader(nonce);

  const requestHeaders = new Headers(req.headers);
  requestHeaders.set("x-nonce", nonce);
  requestHeaders.set("Content-Security-Policy", csp);

  const { pathname } = req.nextUrl;
  if (pathname.startsWith("/admin") && pathname !== ADMIN_LOGIN_PATH) {
    if (!(await hasAdminCookie(req))) {
      return withCsp(
        NextResponse.redirect(new URL(ADMIN_LOGIN_PATH, req.url), 307),
        csp
      );
    }
  }

  // Optimistic redirect only (no database call in middleware). Protected pages
  // and server actions perform the authoritative Better Auth session check.
  if (isProtectedPath(pathname) && !getSessionCookie(req)) {
    return withCsp(
      NextResponse.redirect(new URL("/sign-in", req.url), 307),
      csp
    );
  }

  return nextWithHeaders(csp, requestHeaders);
}

export const config = {
  matcher: [
    "/((?!_next|api/health|[^?]*\\.(?:html?|css|js(?!on)|jpe?g|webp|png|gif|svg|ttf|woff2?|ico|csv|docx?|xlsx?|zip|webmanifest)).*)",
    "/(api|trpc)((?!health).*)",
  ],
};
