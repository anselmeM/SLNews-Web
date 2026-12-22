import { randomUUID } from "node:crypto";
import { hashPassword } from "better-auth/crypto";
import { isOwnerOrAdminEmail } from "@/lib/auth-callbacks";

/**
 * Safe server-side owner bootstrap.
 *
 * Public sign-up is disabled and unverified identities cannot link to existing
 * app rows or hold ADMIN, so the owner is provisioned out-of-band with a
 * verified Better Auth identity and an ADMIN app User row. The email must be on
 * the owner/admin whitelist; the password never leaves the caller.
 */

export interface OwnerProvisioningInput {
  email: string;
  password: string;
  name?: string;
}

export interface OwnerProvisioningResult {
  authUserId: string;
  appUserId: string;
  email: string;
  created: boolean;
}

export class OwnerProvisioningError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "OwnerProvisioningError";
  }
}

interface OwnerProvisioningDb {
  betterAuthUser: {
    findUnique(args: {
      where: { email: string };
      select: { id: true; name: true };
    }): Promise<{ id: string; name: string } | null>;
    update(args: {
      where: { email: string };
      data: { emailVerified: boolean; name?: string };
    }): Promise<{ id: string; name: string }>;
    create(args: {
      data: {
        id: string;
        email: string;
        name: string;
        emailVerified: boolean;
      };
    }): Promise<{ id: string; name: string }>;
  };
  betterAuthAccount: {
    findFirst(args: {
      where: { userId: string; providerId: string };
      select: { id: true };
    }): Promise<{ id: string } | null>;
    update(args: {
      where: { id: string };
      data: { password: string };
    }): Promise<unknown>;
    create(args: {
      data: {
        id: string;
        accountId: string;
        providerId: string;
        userId: string;
        password: string;
      };
    }): Promise<unknown>;
  };
  user: {
    upsert(args: {
      where: { email: string };
      update: { role: "ADMIN"; emailVerified: Date };
      create: {
        id: string;
        email: string;
        name: string;
        role: "ADMIN";
        emailVerified: Date;
      };
    }): Promise<{ id: string }>;
  };
}

export async function provisionOwner(
  db: OwnerProvisioningDb,
  input: OwnerProvisioningInput,
  hash: (password: string) => Promise<string> = hashPassword
): Promise<OwnerProvisioningResult> {
  const email = input.email.trim().toLowerCase();
  if (!email) {
    throw new OwnerProvisioningError("An owner email is required.");
  }
  if (!isOwnerOrAdminEmail(email)) {
    throw new OwnerProvisioningError(
      `Refusing to provision ${email}: it is not on the owner/admin whitelist.`
    );
  }
  if (input.password.length < 8) {
    throw new OwnerProvisioningError(
      "Owner password must be at least 8 characters."
    );
  }

  const providedName = input.name?.trim();
  const existing = await db.betterAuthUser.findUnique({
    where: { email },
    select: { id: true, name: true },
  });
  const authUser = existing
    ? await db.betterAuthUser.update({
        where: { email },
        data: {
          emailVerified: true,
          ...(providedName ? { name: providedName } : {}),
        },
      })
    : await db.betterAuthUser.create({
        data: {
          id: randomUUID(),
          email,
          name: providedName || "Salone Daily Owner",
          emailVerified: true,
        },
      });

  const passwordHash = await hash(input.password);
  const credential = await db.betterAuthAccount.findFirst({
    where: { userId: authUser.id, providerId: "credential" },
    select: { id: true },
  });
  if (credential) {
    await db.betterAuthAccount.update({
      where: { id: credential.id },
      data: { password: passwordHash },
    });
  } else {
    await db.betterAuthAccount.create({
      data: {
        id: randomUUID(),
        accountId: authUser.id,
        providerId: "credential",
        userId: authUser.id,
        password: passwordHash,
      },
    });
  }

  const verifiedAt = new Date();
  const appUser = await db.user.upsert({
    where: { email },
    update: { role: "ADMIN", emailVerified: verifiedAt },
    create: {
      id: authUser.id,
      email,
      name: authUser.name || providedName || "Salone Daily Owner",
      role: "ADMIN",
      emailVerified: verifiedAt,
    },
  });

  return {
    authUserId: authUser.id,
    appUserId: appUser.id,
    email,
    created: !existing,
  };
}
