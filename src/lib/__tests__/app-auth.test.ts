/**
 * Regression tests for the web auth bridge: unverified identities must never
 * link to an existing app User row or hold ADMIN, while verified identities
 * keep the existing upsert/whitelist behaviour.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/headers", () => ({
  headers: vi.fn(async () => new Headers()),
}));

vi.mock("@/lib/auth", () => ({
  auth: { api: { getSession: vi.fn() } },
}));

vi.mock("@/lib/db", () => ({
  db: { user: { upsert: vi.fn() } },
}));

vi.mock("@/lib/error-reporting", () => ({
  reportError: vi.fn(),
}));

import { auth } from "@/auth";
import { auth as betterAuth } from "@/lib/auth";
import { db } from "@/lib/db";

type AsyncMock = ReturnType<typeof vi.fn>;

const getSession = betterAuth.api.getSession as unknown as AsyncMock;
const upsertUser = db.user.upsert as unknown as AsyncMock;

const AUTH_ID = "ba_user_owner";
const OWNER_EMAIL = "anselme.motcho@gmail.com";

function sessionUser(overrides: Record<string, unknown> = {}) {
  return {
    id: AUTH_ID,
    name: "Owner",
    email: OWNER_EMAIL,
    image: null,
    emailVerified: true,
    ...overrides,
  };
}

function dbUser(overrides: Record<string, unknown> = {}) {
  return {
    id: "app_user_1",
    email: OWNER_EMAIL,
    name: "Owner",
    image: null,
    role: "ADMIN",
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  getSession.mockResolvedValue({ user: sessionUser() });
  upsertUser.mockResolvedValue(dbUser());
});

describe("auth() verification gates", () => {
  it("rejects an unverified session for a whitelisted owner email without writing", async () => {
    getSession.mockResolvedValue({
      user: sessionUser({ emailVerified: false }),
    });

    await expect(auth()).resolves.toBeNull();
    expect(upsertUser).not.toHaveBeenCalled();
  });

  it("rejects an unverified session even when its email matches a legacy app user", async () => {
    getSession.mockResolvedValue({
      user: sessionUser({
        email: "reader@example.test",
        emailVerified: false,
      }),
    });

    await expect(auth()).resolves.toBeNull();
    expect(upsertUser).not.toHaveBeenCalled();
  });

  it("treats a missing emailVerified field as unverified", async () => {
    const user = sessionUser();
    delete (user as Record<string, unknown>).emailVerified;
    getSession.mockResolvedValue({ user });

    await expect(auth()).resolves.toBeNull();
    expect(upsertUser).not.toHaveBeenCalled();
  });

  it("links a verified owner session and grants ADMIN", async () => {
    const result = await auth();

    expect(upsertUser).toHaveBeenCalledWith({
      where: { email: OWNER_EMAIL },
      update: { name: "Owner", image: null, role: "ADMIN" },
      create: {
        id: AUTH_ID,
        email: OWNER_EMAIL,
        name: "Owner",
        image: null,
        role: "ADMIN",
      },
    });
    expect(result?.user.role).toBe("ADMIN");
    expect(result?.user.id).toBe("app_user_1");
  });

  it("links a verified reader by email without granting ADMIN", async () => {
    getSession.mockResolvedValue({
      user: sessionUser({ email: "Reader@Example.Test" }),
    });
    upsertUser.mockResolvedValue(
      dbUser({ email: "reader@example.test", role: "USER" })
    );

    const result = await auth();

    expect(upsertUser).toHaveBeenCalledWith({
      where: { email: "reader@example.test" },
      update: { name: "Owner", image: null },
      create: {
        id: AUTH_ID,
        email: "reader@example.test",
        name: "Owner",
        image: null,
        role: "USER",
      },
    });
    expect(result?.user.role).toBe("USER");
  });

  it("demotes a stored ADMIN whose verified email is off the whitelist", async () => {
    getSession.mockResolvedValue({
      user: sessionUser({ email: "reader@example.test" }),
    });
    upsertUser.mockResolvedValue(
      dbUser({ email: "reader@example.test", role: "ADMIN" })
    );

    const result = await auth();

    expect(result?.user.role).toBe("EDITOR");
  });

  it("returns a verified session without an email as USER", async () => {
    getSession.mockResolvedValue({ user: sessionUser({ email: null }) });

    const result = await auth();

    expect(upsertUser).not.toHaveBeenCalled();
    expect(result?.user).toMatchObject({
      id: AUTH_ID,
      email: null,
      role: "USER",
    });
  });
});
