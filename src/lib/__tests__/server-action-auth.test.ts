import { beforeEach, describe, expect, it, vi } from "vitest";

const auth = vi.fn();
const headerGet = vi.fn();

vi.mock("@/auth", () => ({ auth: (...args: unknown[]) => auth(...args) }));
vi.mock("next/headers", () => ({
  headers: async () => ({ get: (name: string) => headerGet(name) }),
}));

const { requireAdminOrCron, requireStaffOrCron } = await import(
  "../server-action-auth"
);

describe("server action guards", () => {
  beforeEach(() => {
    auth.mockReset();
    headerGet.mockReset();
    vi.unstubAllEnvs();
  });

  it("rejects an anonymous caller", async () => {
    auth.mockResolvedValue(null);
    headerGet.mockReturnValue(null);

    await expect(requireAdminOrCron()).rejects.toThrow("Unauthorized");
    await expect(requireStaffOrCron()).rejects.toThrow("Unauthorized");
  });

  it("allows an admin session", async () => {
    auth.mockResolvedValue({ user: { id: "u1", role: "ADMIN" } });

    await expect(requireAdminOrCron()).resolves.toBeUndefined();
  });

  it("keeps admin-only actions away from non-admin staff", async () => {
    auth.mockResolvedValue({ user: { id: "u1", role: "WRITER" } });
    headerGet.mockReturnValue(null);

    await expect(requireAdminOrCron()).rejects.toThrow("Unauthorized");
    await expect(requireStaffOrCron()).resolves.toBeUndefined();
  });

  it("allows the scheduler's bearer secret", async () => {
    vi.stubEnv("CRON_SECRET", "s3cret");
    auth.mockResolvedValue(null);
    headerGet.mockReturnValue("Bearer s3cret");

    await expect(requireAdminOrCron()).resolves.toBeUndefined();
    await expect(requireStaffOrCron()).resolves.toBeUndefined();
  });

  it("rejects a wrong bearer even when a secret is configured", async () => {
    vi.stubEnv("CRON_SECRET", "s3cret");
    auth.mockResolvedValue(null);
    headerGet.mockReturnValue("Bearer guess");

    await expect(requireAdminOrCron()).rejects.toThrow("Unauthorized");
  });
});
