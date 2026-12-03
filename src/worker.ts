import { createMailtrace } from "./client";
import { D1MailtraceStore } from "./d1-store";
import type { CloudflareEmailQueueEvent, CloudflareSendEmailBinding, D1DatabaseLike } from "./types";

export interface MailtraceWorkerEnv {
  DB: D1DatabaseLike;
  EMAIL: CloudflareSendEmailBinding;
  TRACKING_BASE_URL: string;
  APP_SECRET: string;
  API_KEY: string;
  DEFAULT_FROM?: string;
}

interface QueueMessageBatch<T> {
  messages: Array<{ body: T; ack(): void; retry(): void }>;
}

function buildClient(env: MailtraceWorkerEnv) {
  return createMailtrace({
    emailBinding: env.EMAIL,
    store: new D1MailtraceStore(env.DB),
    trackingBaseUrl: env.TRACKING_BASE_URL,
    secret: env.APP_SECRET,
    apiKey: env.API_KEY,
    defaultFrom: env.DEFAULT_FROM,
  });
}

/**
 * Standalone Cloudflare Worker entry point.
 * Handles open pixels (`/t/o/:token.gif`), click redirects (`/t/c/:token`),
 * authenticated JSON API (`/api/send`, `/api/messages`, `/api/stats`),
 * and Cloudflare Email Service delivery event queues (`queue()`).
 */
export default {
  async fetch(request: Request, env: MailtraceWorkerEnv): Promise<Response> {
    const mailtrace = buildClient(env);
    const res = await mailtrace.handleRequest(request);
    return res ?? new Response("Not Found", { status: 404 });
  },

  async queue(batch: QueueMessageBatch<CloudflareEmailQueueEvent>, env: MailtraceWorkerEnv): Promise<void> {
    const mailtrace = buildClient(env);
    for (const msg of batch.messages) {
      try {
        await mailtrace.handleQueueEvent(msg.body);
        msg.ack();
      } catch {
        msg.retry();
      }
    }
  },
};
