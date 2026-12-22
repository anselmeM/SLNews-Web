import { describe, expect, it } from "vitest";
import {
  assertPublicImageUrl,
  isPrivateAddress,
  readBodyWithLimit,
  UnsafeImageUrlError,
} from "@/lib/safe-image-fetch";

describe("safe image fetch", () => {
  it("rejects private and reserved addresses", () => {
    for (const address of [
      "127.0.0.1",
      "10.1.2.3",
      "172.16.0.1",
      "192.168.1.1",
      "169.254.169.254",
      "100.64.0.1",
      "::1",
      "fd00::1",
      "fe80::1",
    ]) {
      expect(isPrivateAddress(address)).toBe(true);
    }
    expect(isPrivateAddress("8.8.8.8")).toBe(false);
  });

  it("rejects localhost and private literals", async () => {
    await expect(
      assertPublicImageUrl("https://127.0.0.1/a.jpg")
    ).rejects.toBeInstanceOf(UnsafeImageUrlError);
    await expect(
      assertPublicImageUrl("https://localhost/a.jpg")
    ).rejects.toBeInstanceOf(UnsafeImageUrlError);
    await expect(
      assertPublicImageUrl("https://[::1]/a.jpg")
    ).rejects.toBeInstanceOf(UnsafeImageUrlError);
  });

  it("returns the validated address for a public literal", async () => {
    const pinned = await assertPublicImageUrl("https://8.8.8.8/a.jpg");
    expect(pinned.url.hostname).toBe("8.8.8.8");
    expect(pinned.address).toBe("8.8.8.8");
    expect(pinned.family).toBe(4);
  });

  it("rejects non-http schemes", async () => {
    await expect(
      assertPublicImageUrl("file:///etc/passwd")
    ).rejects.toBeInstanceOf(UnsafeImageUrlError);
  });
});

describe("readBodyWithLimit", () => {
  it("aborts a chunked body that never ends at the byte cap", async () => {
    let cancelled = false;
    let pulls = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulls += 1;
        controller.enqueue(new Uint8Array(4));
      },
      cancel() {
        cancelled = true;
      },
    });

    await expect(readBodyWithLimit(stream, 10)).rejects.toBeInstanceOf(
      UnsafeImageUrlError
    );
    expect(cancelled).toBe(true);
    // Three 4-byte chunks cross the 10-byte cap; the endless body is not read.
    expect(pulls).toBe(3);
  });

  it("returns every chunk of a body that fits", async () => {
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array([1, 2, 3]));
        controller.enqueue(new Uint8Array([4]));
        controller.close();
      },
    });

    const bytes = await readBodyWithLimit(stream, 10);

    expect(new Uint8Array(bytes)).toEqual(new Uint8Array([1, 2, 3, 4]));
  });

  it("rejects exactly over the cap and accepts exactly at it", async () => {
    const chunks = (size: number) =>
      new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new Uint8Array(size));
          controller.close();
        },
      });

    expect(await readBodyWithLimit(chunks(10), 10)).toHaveProperty(
      "byteLength",
      10
    );
    await expect(readBodyWithLimit(chunks(11), 10)).rejects.toBeInstanceOf(
      UnsafeImageUrlError
    );
  });

  it("rejects a response with no body", async () => {
    await expect(readBodyWithLimit(null, 10)).rejects.toBeInstanceOf(
      UnsafeImageUrlError
    );
  });
});
