/**
 * Auth-resolution tests: bearer JWT first, cookie session second, and the app
 * `User`-row bootstrap that lets a reader sync from a phone that has never
 * opened the website.
 *
 * Better Auth and Prisma are mocked at their module boundaries; the resolver
 * itself is the real one, so the lookup order (betterAuthUser -> app User by
 * id -> by email -> create) is exercised rather than described.
 */
import { createRemoteJWKSet, jwtVerify } from "jose";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  isBearerHeader,
  readBearerToken,
  resolveMobileUser,
} from "../resolve-mobile-user";
import { auth as betterAuth } from "@/lib/auth";
import { db } from "@/lib/db";

vi.mock("jose", () => ({
  createRemoteJWKSet: vi.fn(),
  jwtVerify: vi.fn(),
}));

vi.mock("@/lib/auth", () => ({
  auth: { api: { getSession: vi.fn() } },
}));

vi.mock("@/lib/db", () => ({
  db: {
    user: { findUnique: vi.fn(), update: vi.fn(), create: vi.fn() },
    betterAuthUser: { findUnique: vi.fn() },
  },
}));

type AsyncMock = ReturnType<typeof vi.fn>;

const findUser = db.user.findUnique as unknown as AsyncMock;
const updateUser = db.user.update as unknown as AsyncMock;
const createUser = db.user.create as unknown as AsyncMock;
const findAuthUser = db.betterAuthUser.findUnique as unknown as AsyncMock;
const getSession = betterAuth.api.getSession as unknown as AsyncMock;
const verify = jwtVerify as unknown as AsyncMock;
const createJwks = createRemoteJWKSet as unknown as AsyncMock;

const AUTH_ID = "ba_user_probe_1";
const EMAIL = "probe@example.test";
const BASE_URL = "https://auth.example.test";

function userRow(overrides: Record<string, unknown> = {}) {
  return {
    id: AUTH_ID,
    email: EMAIL,
    name: "Probe Reader",
    image: null,
    role: "USER",
    ...overrides,
  };
}

function authUserRow(overrides: Record<string, unknown> = {}) {
  return {
    id: AUTH_ID,
    name: "Probe Reader",
    email: EMAIL,
    image: null,
    emailVerified: true,
    ...overrides,
  };
}

function headers(init: Record<string, string> = {}): Headers {
  return new Headers(init);
}

beforeEach(() => {
  vi.clearAllMocks();
  process.env.BETTER_AUTH_URL = `${BASE_URL}/`;
  createJwks.mockReturnValue("jwks" as never);
  verify.mockResolvedValue({ payload: { sub: AUTH_ID } } as never);
  findAuthUser.mockResolvedValue(authUserRow());
  getSession.mockResolvedValue(null);
  findUser.mockResolvedValue(null);
  updateUser.mockResolvedValue(userRow());
  createUser.mockResolvedValue(userRow());
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("readBearerToken", () => {
  it("reads a standard bearer header", () => {
    expect(readBearerToken("Bearer abc.def.ghi")).toBe("abc.def.ghi");
    expect(readBearerToken("bearer abc.def.ghi")).toBe("abc.def.ghi");
  });

  it("treats an empty bearer as no token", () => {
    expect(readBearerToken("Bearer ")).toBeNull();
    expect(readBearerToken("Bearer")).toBeNull();
    expect(readBearerToken("")).toBeNull();
    expect(readBearerToken(null)).toBeNull();
  });

  it("rejects another scheme outright", () => {
    expect(readBearerToken("Basic dXNlcjpwYXNz")).toBeNull();
    expect(isBearerHeader("Basic dXNlcjpwYXNz")).toBe(false);
    // `Bearer` with an empty token still has to be a 401, not a cookie fallback.
    expect(isBearerHeader("Bearer ")).toBe(true);
  });
});

describe("resolveMobileUser — bearer", () => {
  it("verifies the JWT against JWKS with issuer/audience and uses sub", async () => {
    const result = await resolveMobileUser(
      headers({ authorization: "Bearer probe.jwt.token" })
    );

    expect(verify).toHaveBeenCalledWith("probe.jwt.token", "jwks", {
      issuer: BASE_URL,
      audience: BASE_URL,
    });
    expect(createJwks).toHaveBeenCalledWith(
      new URL(`${BASE_URL}/api/auth/jwks`)
    );
    expect(findAuthUser).toHaveBeenCalledWith({
      where: { id: AUTH_ID },
      select: {
        id: true,
        name: true,
        email: true,
        image: true,
        emailVerified: true,
      },
    });
    expect(findUser).toHaveBeenCalledWith({ where: { id: AUTH_ID } });
    expect(result?.id).toBe(AUTH_ID);
    expect(getSession).not.toHaveBeenCalled();
  });

  it("is unauthenticated without BETTER_AUTH_URL", async () => {
    delete process.env.BETTER_AUTH_URL;

    await expect(
      resolveMobileUser(headers({ authorization: "Bearer probe.jwt.token" }))
    ).resolves.toBeNull();
    expect(verify).not.toHaveBeenCalled();
  });

  it("is unauthenticated when the JWT verifier rejects the token", async () => {
    verify.mockRejectedValue(new Error("token-expired"));

    await expect(
      resolveMobileUser(headers({ authorization: "Bearer expired.jwt.token" }))
    ).resolves.toBeNull();
    expect(findUser).not.toHaveBeenCalled();
  });

  it("is unauthenticated when a verified token carries no sub", async () => {
    verify.mockResolvedValue({ payload: { email: EMAIL } } as never);

    await expect(
      resolveMobileUser(headers({ authorization: "Bearer odd.jwt.token" }))
    ).resolves.toBeNull();
    expect(findAuthUser).not.toHaveBeenCalled();
  });

  it("is unauthenticated when the Better Auth user no longer exists", async () => {
    findAuthUser.mockResolvedValue(null);

    await expect(
      resolveMobileUser(headers({ authorization: "Bearer deleted.jwt.token" }))
    ).resolves.toBeNull();
    expect(findUser).not.toHaveBeenCalled();
  });

  it("rejects an unverified bearer identity for a whitelisted owner email without linking or granting ADMIN", async () => {
    findAuthUser.mockResolvedValue(
      authUserRow({ email: "anselme.motcho@gmail.com", emailVerified: false })
    );

    const user = await resolveMobileUser(
      headers({ authorization: "Bearer unverified.jwt.token" })
    );

    expect(user).toBeNull();
    expect(findUser).not.toHaveBeenCalled();
    expect(createUser).not.toHaveBeenCalled();
    expect(updateUser).not.toHaveBeenCalled();
  });

  it("rejects an unverified bearer identity that matches a legacy app user email", async () => {
    findAuthUser.mockResolvedValue(authUserRow({ emailVerified: false }));
    findUser.mockResolvedValue(userRow({ id: "cuid_legacy" }));

    const user = await resolveMobileUser(
      headers({ authorization: "Bearer unverified.jwt.token" })
    );

    expect(user).toBeNull();
    expect(findUser).not.toHaveBeenCalled();
    expect(updateUser).not.toHaveBeenCalled();
  });

  it("grants ADMIN to a verified bearer identity on the owner whitelist", async () => {
    findAuthUser.mockResolvedValue(
      authUserRow({ email: "anselme.motcho@gmail.com", emailVerified: true })
    );
    createUser.mockResolvedValue(
      userRow({ email: "anselme.motcho@gmail.com", role: "ADMIN" })
    );

    const user = await resolveMobileUser(
      headers({ authorization: "Bearer verified.jwt.token" })
    );

    expect(createUser).toHaveBeenCalledWith({
      data: expect.objectContaining({
        email: "anselme.motcho@gmail.com",
        role: "ADMIN",
      }),
    });
    expect(user?.role).toBe("ADMIN");
  });

  it("does not fall back to the cookie session when a bearer token is present", async () => {
    verify.mockRejectedValue(new Error("token-expired"));
    getSession.mockResolvedValue({
      user: { id: "someone_else", name: "Other", email: "other@example.test" },
    });

    const user = await resolveMobileUser(
      headers({ authorization: "Bearer expired.token" })
    );

    expect(user).toBeNull();
    expect(getSession).not.toHaveBeenCalled();
  });

  it("is unauthenticated for an empty bearer rather than reading the cookie", async () => {
    getSession.mockResolvedValue({
      user: { id: "someone_else", name: "Other", email: "other@example.test" },
    });

    await expect(
      resolveMobileUser(headers({ authorization: "Bearer " }))
    ).resolves.toBeNull();
    expect(getSession).not.toHaveBeenCalled();
  });
});

describe("resolveMobileUser — cookie session", () => {
  it("uses the Better Auth cookie session when no bearer is present", async () => {
    getSession.mockResolvedValue({
      user: {
        id: AUTH_ID,
        name: "Probe Reader",
        email: EMAIL,
        image: null,
        emailVerified: true,
      },
    });

    const user = await resolveMobileUser(headers());

    expect(user?.id).toBe(AUTH_ID);
    expect(getSession).toHaveBeenCalledWith({ headers: expect.any(Headers) });
    expect(verify).not.toHaveBeenCalled();
  });

  it("rejects an unverified cookie session without linking app data", async () => {
    getSession.mockResolvedValue({
      user: {
        id: AUTH_ID,
        name: "Probe Reader",
        email: "anselme.motcho@gmail.com",
        image: null,
        emailVerified: false,
      },
    });

    await expect(resolveMobileUser(headers())).resolves.toBeNull();
    expect(findUser).not.toHaveBeenCalled();
    expect(createUser).not.toHaveBeenCalled();
  });

  it("is unauthenticated when the cookie session is absent or malformed", async () => {
    getSession.mockResolvedValue(null);
    await expect(resolveMobileUser(headers())).resolves.toBeNull();

    getSession.mockRejectedValue(new Error("bad cookie"));
    await expect(resolveMobileUser(headers())).resolves.toBeNull();
  });

  it("allows a non-bearer Authorization scheme to fall back to the cookie", async () => {
    getSession.mockResolvedValue({
      user: {
        id: AUTH_ID,
        name: "Probe Reader",
        email: EMAIL,
        emailVerified: true,
      },
    });

    const user = await resolveMobileUser(
      headers({ authorization: "Basic dXNlcjpwYXNz" })
    );

    expect(user?.id).toBe(AUTH_ID);
    expect(verify).not.toHaveBeenCalled();
  });
});

describe("ensureMobileUser", () => {
  it("reuses the app row found by auth id without writing", async () => {
    findUser.mockResolvedValueOnce(userRow());

    const result = await resolveMobileUser(
      headers({ authorization: "Bearer probe.jwt.token" })
    );

    expect(result?.id).toBe(AUTH_ID);
    expect(result?.name).toBe("Probe Reader");
    expect(updateUser).not.toHaveBeenCalled();
    expect(createUser).not.toHaveBeenCalled();
  });

  it("backfills a missing email or fallback name on the id-matched row", async () => {
    findUser.mockResolvedValueOnce(
      userRow({ email: null, name: "SLNews User", role: "EDITOR" })
    );
    updateUser.mockResolvedValueOnce(
      userRow({ email: EMAIL, name: "Probe Reader", role: "EDITOR" })
    );

    const result = await resolveMobileUser(
      headers({ authorization: "Bearer probe.jwt.token" })
    );

    expect(updateUser).toHaveBeenCalledWith({
      where: { id: AUTH_ID },
      data: { email: EMAIL, name: "Probe Reader" },
    });
    expect(result?.email).toBe(EMAIL);
    expect(result?.name).toBe("Probe Reader");
    expect(result?.role).toBe("EDITOR");
  });

  it("reuses a pre-Better-Auth row found by email and keeps its cuid", async () => {
    findUser
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(
        userRow({ id: "cuid_authjs", name: "Salone Daily User" })
      );
    updateUser.mockResolvedValueOnce(
      userRow({ id: "cuid_authjs", name: "Probe Reader", image: "https://img" })
    );
    findAuthUser.mockResolvedValueOnce(
      authUserRow({ image: "https://img" })
    );

    const result = await resolveMobileUser(
      headers({ authorization: "Bearer probe.jwt.token" })
    );

    expect(findUser).toHaveBeenNthCalledWith(1, { where: { id: AUTH_ID } });
    expect(findUser).toHaveBeenNthCalledWith(2, { where: { email: EMAIL } });
    expect(updateUser).toHaveBeenCalledWith({
      where: { id: "cuid_authjs" },
      data: { name: "Probe Reader", image: "https://img" },
    });
    expect(result?.id).toBe("cuid_authjs");
    expect(result?.authUserId).toBe(AUTH_ID);
    expect(result?.role).toBe("USER");
    expect(createUser).not.toHaveBeenCalled();
  });

  it("creates the app User row with the Better Auth id for a new reader", async () => {
    findUser.mockResolvedValueOnce(null).mockResolvedValueOnce(null);

    const result = await resolveMobileUser(
      headers({ authorization: "Bearer probe.jwt.token" })
    );

    expect(createUser).toHaveBeenCalledWith({
      data: {
        id: AUTH_ID,
        email: EMAIL,
        name: "Probe Reader",
        image: null,
        role: "USER",
      },
    });
    expect(result?.id).toBe(AUTH_ID);
  });

  it("falls back to the neutral name when the Better Auth name is blank", async () => {
    findAuthUser.mockResolvedValueOnce(authUserRow({ name: "   " }));
    createUser.mockResolvedValueOnce(userRow({ name: "Salone Daily User" }));

    const result = await resolveMobileUser(
      headers({ authorization: "Bearer probe.jwt.token" })
    );

    expect(createUser).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ name: "Salone Daily User" }),
      })
    );
    expect(result?.name).toBe("Salone Daily User");
  });

  it("returns null when user persistence fails", async () => {
    findUser.mockRejectedValueOnce(new Error("db down"));

    await expect(
      resolveMobileUser(headers({ authorization: "Bearer probe.jwt.token" }))
    ).resolves.toBeNull();
  });
});
