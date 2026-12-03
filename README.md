<p align="center">
  <img src="./docs/logo.jpg" alt="Mailtrace Cloudflare Mascot" width="140" style="border-radius: 24px;" />
</p>

<h1 align="center">@mailtrace/cloudflare</h1>

Zero-dependency TypeScript library + standalone Cloudflare Worker for **email open tracking, click tracking, and delivery analytics** powered by **Cloudflare Email Sending (`send_email` binding)** and **Cloudflare D1**.

- 100% Web Standard APIs (`crypto.subtle`, `fetch`, `Response`) — no Node.js polyfills required.
- Uses Cloudflare's native `send_email` binding (`env.EMAIL.send(...)`) — no SMTP credentials needed.
- Tracks **opens** (1x1 transparent GIF), **clicks** (302 redirects), and **Cloudflare Email Service Queue delivery events** (`delivered`, `bounced`, `complained`, `deferred`, `suppressed`, `failed`).
- Classifies **Gmail Image Proxy**, **Apple Mail Privacy Protection**, **Yahoo Proxy**, and security bots/scanners.

> Looking for the full self-hosted Docker dashboard + SMTP relay + iRedMail admin panel? See [`DiogoDuart3/mailtrace`](https://github.com/DiogoDuart3/mailtrace).

## Preview (Mailtrace Ecosystem)

![Mailtrace Overview](./docs/screenshots/overview.png)
![Mailtrace Message Detail](./docs/screenshots/message-detail.png)

## 1. Use as a TypeScript Library in Your Own Worker

Apply the D1 schema once:

```bash
wrangler d1 create mailtrace
wrangler d1 execute mailtrace --file=./packages/cloudflare/schema.sql
```

Then use `createMailtrace` inside any Cloudflare Worker or Hono app:

```ts
import { createMailtrace, D1MailtraceStore } from "@mailtrace/cloudflare";

export default {
  async fetch(request: Request, env: Env) {
    const mailtrace = createMailtrace({
      emailBinding: env.EMAIL, // Cloudflare `send_email` binding
      store: new D1MailtraceStore(env.DB),
      trackingBaseUrl: "https://track.yourdomain.com",
      secret: env.APP_SECRET,
      defaultFrom: { email: "hello@yourdomain.com", name: "My App" },
    });

    // Serve `/t/o/:token.gif` (open pixel) and `/t/c/:token` (click redirect)
    const trackingRes = await mailtrace.handleRequest(request);
    if (trackingRes) return trackingRes;

    // Send a tracked email from anywhere in your Worker
    if (new URL(request.url).pathname === "/welcome") {
      const results = await mailtrace.send({
        project: "my-saas",
        to: "alice@example.com",
        subject: "Welcome to My App",
        html: '<p>Hi Alice! <a href="https://yourdomain.com/dashboard">Open Dashboard</a></p>',
      });
      return Response.json(results);
    }

    return new Response("OK");
  },

  // Optional: ingest Cloudflare Email Service delivery/bounce queue events
  async queue(batch: MessageBatch<any>, env: Env) {
    const mailtrace = createMailtrace({
      emailBinding: env.EMAIL,
      store: new D1MailtraceStore(env.DB),
      trackingBaseUrl: "https://track.yourdomain.com",
      secret: env.APP_SECRET,
    });
    for (const msg of batch.messages) {
      await mailtrace.handleQueueEvent(msg.body);
      msg.ack();
    }
  },
};
```

## 2. Deploy as a Standalone Cloudflare Worker

```bash
cd packages/cloudflare
cp wrangler.example.toml wrangler.toml
# Edit wrangler.toml with your D1 database_id and domain
wrangler secret put APP_SECRET
wrangler secret put API_KEY
wrangler deploy
```

Then send tracked emails from any project via HTTP:

```bash
curl -X POST https://track.yourdomain.com/api/send \
  -H "Authorization: Bearer YOUR_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "project": "oponto",
    "to": "alice@example.com",
    "subject": "Hello from Cloudflare!",
    "html": "<p>Tracked via Cloudflare Email Sending + D1. <a href=\"https://example.com\">Visit</a></p>"
  }'
```

Query stats & messages:
- `GET /api/stats?project=oponto`
- `GET /api/messages?project=oponto`
- `GET /api/messages/:id`
