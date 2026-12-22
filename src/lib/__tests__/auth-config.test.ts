import { describe, expect, it } from "vitest";
import { auth } from "@/lib/auth";

describe("Better Auth security configuration", () => {
  it("disables public sign-up until email verification is available", () => {
    const { emailAndPassword } = auth.options;

    expect(emailAndPassword?.enabled).toBe(true);
    expect(emailAndPassword?.disableSignUp).toBe(true);
    expect(emailAndPassword?.requireEmailVerification).toBe(true);
    expect(emailAndPassword?.autoSignIn).toBe(false);
  });

  it("uses explicit rate-limit buckets for authentication endpoints", () => {
    const { rateLimit } = auth.options;

    expect(rateLimit?.window).toBe(10);
    expect(rateLimit?.max).toBe(100);
    expect(rateLimit?.customRules).toMatchObject({
      "/sign-in/*": { window: 10, max: 3 },
      "/sign-up/*": { window: 10, max: 3 },
    });
  });

  it("issues mobile JWTs with a five-minute lifetime", () => {
    const jwtPlugin = auth.options.plugins?.find(
      (plugin) => plugin.id === "jwt"
    );
    const jwtOptions = (
      jwtPlugin as
        | { options?: { jwt?: { expirationTime?: string } } }
        | undefined
    )?.options?.jwt;

    expect(jwtOptions?.expirationTime).toBe("5m");
  });
});
