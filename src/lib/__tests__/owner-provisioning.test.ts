import { describe, expect, it, vi } from "vitest";
import {
  OwnerProvisioningError,
  provisionOwner,
} from "../owner-provisioning";

function fakeDb() {
  const db = {
    betterAuthUser: {
      findUnique: vi.fn(),
      update: vi.fn(),
      create: vi.fn(),
    },
    betterAuthAccount: {
      findFirst: vi.fn(),
      update: vi.fn(),
      create: vi.fn(),
    },
    user: {
      upsert: vi.fn(),
    },
  };
  db.betterAuthUser.findUnique.mockResolvedValue(null);
  db.betterAuthUser.create.mockImplementation(
    async ({ data }: { data: { id: string; name: string } }) => ({
      id: data.id,
      name: data.name,
    })
  );
  db.betterAuthUser.update.mockImplementation(
    async ({
      data,
    }: {
      data: { emailVerified: boolean; name?: string };
    }) => ({
      id: "auth_owner",
      name: data.name ?? "Owner",
    })
  );
  db.betterAuthAccount.findFirst.mockResolvedValue(null);
  db.betterAuthAccount.create.mockResolvedValue({});
  db.betterAuthAccount.update.mockResolvedValue({});
  db.user.upsert.mockImplementation(
    async ({ create }: { create: { id: string } }) => ({ id: create.id })
  );
  return db;
}

const OWNER_EMAIL = "anselme.motcho@gmail.com";
const fastHash = async (password: string) => `hash:${password}`;

describe("provisionOwner", () => {
  it("refuses an email that is not on the owner/admin whitelist", async () => {
    const db = fakeDb();

    await expect(
      provisionOwner(
        db,
        { email: "attacker@example.test", password: "longenough" },
        fastHash
      )
    ).rejects.toBeInstanceOf(OwnerProvisioningError);
    expect(db.betterAuthUser.create).not.toHaveBeenCalled();
    expect(db.user.upsert).not.toHaveBeenCalled();
  });

  it("refuses a short password", async () => {
    const db = fakeDb();

    await expect(
      provisionOwner(db, { email: OWNER_EMAIL, password: "short" }, fastHash)
    ).rejects.toBeInstanceOf(OwnerProvisioningError);
    expect(db.betterAuthUser.create).not.toHaveBeenCalled();
  });

  it("creates a verified auth identity, credential account and ADMIN app user", async () => {
    const db = fakeDb();

    const result = await provisionOwner(
      db,
      { email: OWNER_EMAIL, password: "longenough", name: "Owner Name" },
      fastHash
    );

    expect(db.betterAuthUser.create).toHaveBeenCalledWith({
      data: {
        id: expect.any(String),
        email: OWNER_EMAIL,
        name: "Owner Name",
        emailVerified: true,
      },
    });
    expect(db.betterAuthAccount.create).toHaveBeenCalledWith({
      data: {
        id: expect.any(String),
        accountId: result.authUserId,
        providerId: "credential",
        userId: result.authUserId,
        password: "hash:longenough",
      },
    });
    expect(db.user.upsert).toHaveBeenCalledWith({
      where: { email: OWNER_EMAIL },
      update: { role: "ADMIN", emailVerified: expect.any(Date) },
      create: {
        id: result.authUserId,
        email: OWNER_EMAIL,
        name: "Owner Name",
        role: "ADMIN",
        emailVerified: expect.any(Date),
      },
    });
    expect(result).toMatchObject({
      email: OWNER_EMAIL,
      authUserId: result.authUserId,
      appUserId: result.authUserId,
      created: true,
    });
  });

  it("repairs an existing unverified auth user and its credential password", async () => {
    const db = fakeDb();
    db.betterAuthUser.findUnique.mockResolvedValue({
      id: "auth_owner",
      name: "Owner",
    });
    db.betterAuthAccount.findFirst.mockResolvedValue({ id: "acct_1" });

    const result = await provisionOwner(
      db,
      { email: "ANSELME.MOTCHO@GMAIL.COM", password: "newpassword" },
      fastHash
    );

    expect(db.betterAuthUser.update).toHaveBeenCalledWith({
      where: { email: OWNER_EMAIL },
      data: { emailVerified: true },
    });
    expect(db.betterAuthAccount.update).toHaveBeenCalledWith({
      where: { id: "acct_1" },
      data: { password: "hash:newpassword" },
    });
    expect(db.betterAuthAccount.create).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      authUserId: "auth_owner",
      appUserId: "auth_owner",
      created: false,
    });
  });
});
