import { lookup } from "node:dns/promises";
import net from "node:net";
import { Agent, fetch as pinnedFetch } from "undici";

/** Thrown when a URL must not be fetched (scheme, host or resolved address). */
export class UnsafeImageUrlError extends Error {}

const BLOCKED_HOSTS = ["localhost", "metadata.google.internal"];

/** TRUE for loopback, RFC1918, link-local, CGNAT, multicast and v6 equivalents. */
export function isPrivateAddress(address: string): boolean {
  if (net.isIPv4(address)) {
    const parts = address.split(".").map(Number);
    const a = parts[0] ?? 0;
    const b = parts[1] ?? 0;
    if (a === 10 || a === 127 || a === 0) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a >= 224) return true;
    return false;
  }
  if (net.isIPv6(address)) {
    const value = address.toLowerCase();
    if (value === "::1" || value === "::") return true;
    if (
      value.startsWith("fe8") ||
      value.startsWith("fe9") ||
      value.startsWith("fea") ||
      value.startsWith("feb")
    )
      return true;
    if (value.startsWith("fc") || value.startsWith("fd")) return true;
    if (value.startsWith("::ffff:")) return isPrivateAddress(value.slice(7));
    return false;
  }
  return true;
}

/** A URL plus the exact address the request must connect to. */
export interface PinnedImageUrl {
  url: URL;
  address: string;
  family: 4 | 6;
}

function normaliseHostname(url: URL): string {
  return url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
}

/**
 * Rejects non-https, private literals and hostnames that resolve privately.
 *
 * The returned address is the one the caller must pin for the real request.
 * Validating DNS and then letting fetch re-resolve the hostname would leave a
 * DNS-rebinding window; callers must use the returned address.
 */
export async function assertPublicImageUrl(
  raw: string
): Promise<PinnedImageUrl> {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw new UnsafeImageUrlError("invalid url");
  }
  // Publisher feeds still advertise http; upgrade before validating.
  if (url.protocol === "http:") url.protocol = "https:";
  if (url.protocol !== "https:") throw new UnsafeImageUrlError("scheme");

  const host = normaliseHostname(url);
  if (
    BLOCKED_HOSTS.includes(host) ||
    host.endsWith(".local") ||
    host.endsWith(".internal")
  ) {
    throw new UnsafeImageUrlError("host");
  }
  if (net.isIP(host)) {
    if (isPrivateAddress(host)) throw new UnsafeImageUrlError("address");
    return {
      url,
      address: host,
      family: net.isIPv6(host) ? 6 : 4,
    };
  }

  let addresses: Array<{ address: string; family: number }>;
  try {
    addresses = await lookup(host, { all: true, verbatim: true });
  } catch {
    throw new UnsafeImageUrlError("dns");
  }
  if (addresses.length === 0) throw new UnsafeImageUrlError("dns");
  // Any private answer is fatal: a mixed-answer host could otherwise race the
  // public address during the fetch (DNS rebinding).
  if (addresses.some((entry) => isPrivateAddress(entry.address))) {
    throw new UnsafeImageUrlError("address");
  }
  const chosen = addresses[0];
  if (!chosen) throw new UnsafeImageUrlError("dns");
  return {
    url,
    address: chosen.address,
    family: chosen.family === 6 ? 6 : 4,
  };
}

export interface FetchedImage {
  bytes: ArrayBuffer;
  contentType: string;
  finalUrl: string;
}

const MAX_REDIRECTS = 3;
const MAX_BYTES = 8 * 1024 * 1024;

/**
 * Reads at most [maxBytes] from [body], cancelling the stream as soon as the
 * limit is crossed.
 *
 * `content-length` is a hint a server can omit or lie about, so the real cap
 * has to be enforced while the bytes arrive: nothing past the limit is ever
 * buffered and the upstream connection is cancelled instead of downloaded.
 */
export async function readBodyWithLimit(
  body: ReadableStream<Uint8Array> | null,
  maxBytes: number
): Promise<ArrayBuffer> {
  if (!body) throw new UnsafeImageUrlError("empty");
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new UnsafeImageUrlError("too-large");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes.buffer;
}

/** Connect only to the address that passed validation, never a fresh lookup. */
function pinnedDispatcher(pinned: PinnedImageUrl): Agent {
  return new Agent({
    connect: {
      lookup: (_hostname, options, callback) => {
        // Node's custom lookup has two callback contracts: a single address, or
        // an address array when `options.all` is set (which undici does).
        if ((options as { all?: boolean } | undefined)?.all) {
          callback(null, [{ address: pinned.address, family: pinned.family }]);
          return;
        }
        callback(null, pinned.address, pinned.family);
      },
    },
  });
}

/**
 * Fetches an image without following redirects blindly.
 *
 * Every hop is re-validated (scheme, private literal, DNS answer) and the
 * validated address is pinned into the connection. This closes both the
 * redirect-to-internal SSRF and the validate-then-re-resolve rebinding gap.
 */
export async function fetchImageSafely(
  raw: string,
  options: { timeoutMs?: number; userAgent?: string } = {}
): Promise<FetchedImage> {
  let current = await assertPublicImageUrl(raw);
  const timeout = options.timeoutMs ?? 12_000;

  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    const dispatcher = pinnedDispatcher(current);
    try {
      const response = await pinnedFetch(current.url, {
        dispatcher,
        redirect: "manual",
        headers: {
          "user-agent":
            options.userAgent ??
            "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124 Mobile Safari/537.36 SaloneDaily/1.0",
          accept: "image/avif,image/webp,image/*,*/*;q=0.8",
          referer: `${current.url.origin}/`,
        },
        signal: AbortSignal.timeout(timeout),
      });

      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get("location");
        await response.body?.cancel();
        if (!location) throw new UnsafeImageUrlError("redirect");
        const next = new URL(location, current.url).toString();
        current = await assertPublicImageUrl(next);
        continue;
      }

      if (!response.ok) {
        await response.body?.cancel();
        throw new Error(`upstream ${response.status}`);
      }
      const contentType = response.headers.get("content-type") ?? "";
      if (!contentType.startsWith("image/")) {
        await response.body?.cancel();
        throw new UnsafeImageUrlError("content-type");
      }
      const declared = Number(response.headers.get("content-length") ?? "0");
      if (declared > MAX_BYTES) {
        await response.body?.cancel();
        throw new UnsafeImageUrlError("too-large");
      }
      // The declared length is only a fast reject; the stream enforces the cap.
      const bytes = await readBodyWithLimit(
        response.body as ReadableStream<Uint8Array> | null,
        MAX_BYTES
      );
      return { bytes, contentType, finalUrl: current.url.toString() };
    } finally {
      await dispatcher.close();
    }
  }
  throw new UnsafeImageUrlError("too-many-redirects");
}
