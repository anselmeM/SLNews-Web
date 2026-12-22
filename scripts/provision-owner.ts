/**
 * Server-side owner bootstrap.
 *
 * Usage:
 *   OWNER_PASSWORD='<at least 8 characters>' npm run provision:owner -- --email owner@example.com [--name "Owner"]
 *
 * The password is read from the environment (never a CLI argument) so it does
 * not end up in shell history or process listings. The email must be on the
 * owner/admin whitelist in `src/lib/auth-callbacks.ts` (or ADMIN_EMAIL).
 */
import "dotenv/config";
import { db } from "../src/lib/db";
import {
  OwnerProvisioningError,
  provisionOwner,
} from "../src/lib/owner-provisioning";

function readArg(name: string): string | undefined {
  const index = process.argv.indexOf(name);
  if (index === -1) return undefined;
  const value = process.argv[index + 1];
  return value && !value.startsWith("--") ? value : undefined;
}

async function main() {
  const email = readArg("--email") ?? process.env.OWNER_EMAIL ?? "";
  const name = readArg("--name") ?? process.env.OWNER_NAME;
  const password = process.env.OWNER_PASSWORD ?? "";

  if (!email) {
    throw new OwnerProvisioningError(
      "Pass --email <address> (or set OWNER_EMAIL)."
    );
  }
  if (!password) {
    throw new OwnerProvisioningError(
      "Set OWNER_PASSWORD to the owner's initial password (at least 8 characters)."
    );
  }

  const result = await provisionOwner(db, { email, password, name });
  console.log(
    `Owner provisioned: ${result.email} (auth ${result.authUserId}, app ${result.appUserId}, ${result.created ? "created" : "updated"}).`
  );
}

main()
  .catch((error: unknown) => {
    if (error instanceof OwnerProvisioningError) {
      console.error(error.message);
    } else {
      console.error(
        "Owner provisioning failed:",
        error instanceof Error ? error.message : String(error)
      );
    }
    process.exitCode = 1;
  })
  .finally(async () => {
    await db.$disconnect().catch(() => {});
  });
