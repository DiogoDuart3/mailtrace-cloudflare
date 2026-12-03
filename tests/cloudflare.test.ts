import { describe, expect, test } from "bun:test";
import {
  createMailtrace,
  MemoryMailtraceStore,
  type CloudflareSendEmailBinding,
} from "../src";

function createMockEmailBinding() {
  const sent: Array<Parameters<CloudflareSendEmailBinding["send"]>[0]> = [];
  const binding: CloudflareSendEmailBinding = {
    async send(message) {
      sent.push(message);
      return { messageId: `<cf-msg-${sent.length}@yourdomain.com>` };
    },
  };
  return { binding, sent };
}

describe("@mailtrace/cloudflare", () => {
  test("sends via Cloudflare send_email binding, tracks opens/clicks, and ingests CF queue delivery events", async () => {
    const { binding, sent } = createMockEmailBinding();
    const store = new MemoryMailtraceStore();
    const seenEvents: string[] = [];

    const mailtrace = createMailtrace({
      emailBinding: binding,
      store,
      trackingBaseUrl: "https://track.yourdomain.com",
      secret: "cf-test-secret",
      defaultFrom: { email: "hello@yourdomain.com", name: "My App" },
      apiKey: "cf_secret_key",
      onEvent(event) {
        seenEvents.push(event.type);
      },
    });

    // 1. Send tracked email via Cloudflare Email Sending
    const [res] = await mailtrace.send({
      project: "oponto",
      to: "alice@example.com",
      subject: "Cloudflare Tracked Email",
      html: '<p>Hello! <a href="https://yourdomain.com/go">Open App</a></p>',
      headers: { "X-Custom-Tag": "welcome", "Ignored-Header": "nope" },
    });

    expect(res.status).toBe("sent");
    expect(res.providerMessageId).toBe("cf-msg-1@yourdomain.com");
    expect(sent).toHaveLength(1);
    expect(sent[0].headers?.["X-Mailtrace-ID"]).toBe(res.messageId);
    expect(sent[0].headers?.["X-Custom-Tag"]).toBe("welcome");
    expect(sent[0].headers?.["Ignored-Header"]).toBeUndefined();
    expect(sent[0].html).toContain(`/t/o/${res.trackingToken}.gif`);

    // 2. Simulate Cloudflare Email Service Queue `delivered` event (with dedupe check)
    const queuePayload = {
      type: "cf.email.sending.message.delivered",
      metadata: { eventTimestamp: "2026-12-03T22:30:00.000Z" },
      payload: { eventId: "evt_001", messageId: "<cf-msg-1@yourdomain.com>" },
    };
    expect(await mailtrace.handleQueueEvent(queuePayload)).toEqual({ matched: true, applied: true });
    expect(await mailtrace.handleQueueEvent(queuePayload)).toEqual({ matched: true, applied: false });

    // 3. Open pixel via handleRequest()
    const openRes = await mailtrace.handleRequest(
      new Request(`https://track.yourdomain.com/t/o/${res.trackingToken}.gif`, {
        headers: {
          "User-Agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Mobile/15E148",
          "CF-Connecting-IP": "198.51.100.42",
        },
      }),
    );
    expect(openRes?.status).toBe(200);
    expect(openRes?.headers.get("content-type")).toBe("image/gif");

    // 4. Click redirect via handleRequest()
    const linkMatch = sent[0].html!.match(/\/t\/c\/([A-Za-z0-9_-]+)/);
    expect(linkMatch).not.toBeNull();
    const clickRes = await mailtrace.handleRequest(
      new Request(`https://track.yourdomain.com/t/c/${linkMatch![1]}`, {
        headers: { "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)" },
      }),
    );
    expect(clickRes?.status).toBe(302);
    expect(clickRes?.headers.get("location")).toBe("https://yourdomain.com/go");

    // 5. Inspect stats and message via authenticated Worker HTTP API
    const statsRes = await mailtrace.handleRequest(
      new Request("https://track.yourdomain.com/api/stats?project=oponto", {
        headers: { Authorization: "Bearer cf_secret_key" },
      }),
    );
    expect(statsRes?.status).toBe(200);
    expect(await statsRes!.json()).toEqual({
      total: 1,
      delivered: 1,
      opened: 1,
      clicked: 1,
      bounced: 0,
      failed: 0,
      openRate: 100,
      clickRate: 100,
    });

    const msg = await mailtrace.getMessage(res.messageId);
    expect(msg?.status).toBe("clicked");
    expect(msg?.openCount).toBe(1);
    expect(msg?.uniqueOpenCount).toBe(1);
    expect(msg?.clickCount).toBe(1);
    expect(msg?.deliveredAt).toBe("2026-12-03T22:30:00.000Z");
    expect(seenEvents).toEqual(["delivered", "opened", "clicked"]);
  });

  test("handles Cloudflare bounce and suppression queue events", async () => {
    const { binding } = createMockEmailBinding();
    const store = new MemoryMailtraceStore();
    const mailtrace = createMailtrace({
      emailBinding: binding,
      store,
      trackingBaseUrl: "https://track.yourdomain.com",
      secret: "cf-test-secret",
      defaultFrom: "hello@yourdomain.com",
    });

    const [res] = await mailtrace.send({
      to: "bounced@example.com",
      subject: "Test Bounce",
      text: "Hello",
    });

    await mailtrace.handleQueueEvent({
      type: "cf.email.sending.message.bounced",
      payload: { eventId: "evt_bounce_1", messageId: res.providerMessageId, bounce: { type: "hard" } },
    });

    const msg = await mailtrace.getMessage(res.messageId);
    expect(msg?.status).toBe("bounced");
    expect(msg?.bouncedAt).toBeTruthy();
  });
});
