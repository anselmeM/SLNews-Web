import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const sendTopicPush = vi.fn();

vi.mock("@/lib/push/fcm", () => ({
  sendTopicPush: (...args: unknown[]) => sendTopicPush(...args),
}));

const { GET, POST } = await import("../route");

const ADMIN_KEY = "preview-test-key";

function request(method: string, body?: unknown): Request {
  return new Request("http://localhost/api/mobile/v1/push/preview", {
    method,
    headers: {
      "x-admin-key": ADMIN_KEY,
      "content-type": "application/json",
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

describe("/api/mobile/v1/push/preview", () => {
  beforeEach(() => {
    vi.stubEnv("PUSH_ADMIN_KEY", ADMIN_KEY);
    sendTopicPush.mockReset();
    sendTopicPush.mockImplementation(async (topic: string) => ({
      ok: true,
      topic,
    }));
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("advertises the salonedaily topic namespace", async () => {
    const response = await GET(request("GET"));
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.note).toContain("salonedaily_topic_politics");
    expect(body.note).toContain("salonedaily_team_lal");
    expect(body.note).not.toContain("slnews_");
  });

  it("normalises a segment to one salonedaily prefix and previews without sending", async () => {
    for (const segment of [
      "topic_politics",
      "salonedaily_topic_politics",
      " slnews_topic_politics ",
    ]) {
      const response = await POST(
        request("POST", { segment, title: "Preview", body: "Body" })
      );
      const body = await response.json();

      expect(response.status, segment).toBe(200);
      expect(body.preview.topic, segment).toBe("salonedaily_topic_politics");
      expect(body.sent).toBe(false);
    }
    expect(sendTopicPush).not.toHaveBeenCalled();
  });

  it("sanitises the segment and sends to the matching salonedaily topic", async () => {
    const response = await POST(
      request("POST", {
        segment: "team lal",
        title: "Team update",
        body: "Leone Stars news",
        dryRun: false,
      })
    );
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.preview.topic).toBe("salonedaily_team_lal");
    expect(body.sent).toBe(true);
    expect(sendTopicPush).toHaveBeenCalledWith(
      "salonedaily_team_lal",
      expect.objectContaining({
        title: "Team update",
        body: "Leone Stars news",
        url: "/for_you",
        category: "team_lal",
      })
    );
  });
});
