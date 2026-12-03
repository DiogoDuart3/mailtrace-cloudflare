import {
  classifyUserAgent,
  generateToken,
  hashIp,
  isSafeHttpUrl,
  rewriteHtmlForTracking,
  stripHtmlToText,
  TRANSPARENT_GIF,
} from "./rewriter";
import type {
  CloudflareAddress,
  CloudflareEmailQueueEvent,
  EmailStatus,
  MailtraceCloudflareOptions,
  SendTrackedEmailInput,
  SendTrackedEmailResult,
  TrackedLink,
  TrackedMessage,
  TrackingEvent,
} from "./types";

function extractEmail(addr: CloudflareAddress): string {
  return (typeof addr === "string" ? addr : addr.email).trim().toLowerCase();
}

function normalizeCloudflareMessageId(value: string | null | undefined): string {
  return (value ?? "").trim().replace(/^<|>$/g, "");
}

/** Only `X-` headers are accepted by Cloudflare Email Service (`E_HEADER_NOT_ALLOWED`). */
function filterCloudflareHeaders(headers: Record<string, string> | undefined): Record<string, string> {
  if (!headers) return {};
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers)) {
    if (/^x-/i.test(key)) result[key] = value;
  }
  return result;
}

function getClientIp(request: Request): string {
  const cf = request.headers.get("cf-connecting-ip");
  if (cf) return cf.trim();
  const xff = request.headers.get("x-forwarded-for");
  if (xff) return xff.split(",")[0].trim();
  return request.headers.get("x-real-ip")?.trim() || "";
}

function gifResponse(): Response {
  return new Response(TRANSPARENT_GIF, {
    status: 200,
    headers: {
      "Content-Type": "image/gif",
      "Content-Length": String(TRANSPARENT_GIF.length),
      "Cache-Control": "no-store, no-cache, must-revalidate, proxy-revalidate, max-age=0",
      Pragma: "no-cache",
      Expires: "0",
    },
  });
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8" },
  });
}

export function createMailtrace(options: MailtraceCloudflareOptions) {
  const trackingBaseUrl = options.trackingBaseUrl.replace(/\/+$/, "");
  const defaultTrackOpens = options.trackOpens ?? true;
  const defaultTrackClicks = options.trackClicks ?? true;

  /**
   * Rewrites HTML with an open pixel & click redirects, stores metadata in D1/store,
   * and sends through Cloudflare Email Service (`env.EMAIL.send(...)`).
   */
  async function send(input: SendTrackedEmailInput): Promise<SendTrackedEmailResult[]> {
    const from = input.from ?? options.defaultFrom;
    if (!from) {
      throw new Error("Mailtrace: `from` address is required (or configure `defaultFrom`).");
    }

    const project = (input.project || "default").trim();
    const recipients = Array.isArray(input.to) ? input.to : [input.to];
    const trackOpens = input.trackOpens ?? defaultTrackOpens;
    const trackClicks = input.trackClicks ?? defaultTrackClicks;
    const results: SendTrackedEmailResult[] = [];

    for (const recipient of recipients) {
      const messageId = crypto.randomUUID();
      const trackingToken = generateToken(18);
      const now = new Date().toISOString();
      const toEmail = extractEmail(recipient);

      let trackedHtml = input.html;
      let pixelUrl: string | null = null;
      let links: TrackedLink[] = [];

      if (input.html) {
        const rewritten = rewriteHtmlForTracking({
          html: input.html,
          trackingBaseUrl,
          openToken: trackingToken,
          trackOpens,
          trackClicks,
        });
        trackedHtml = rewritten.html;
        pixelUrl = rewritten.pixelUrl;
        links = rewritten.links.map((l) => ({
          token: l.token,
          messageId,
          originalUrl: l.originalUrl,
          clickCount: 0,
          createdAt: now,
        }));
      }

      const message: TrackedMessage = {
        id: messageId,
        project,
        trackingToken,
        providerMessageId: "",
        from: extractEmail(from),
        to: toEmail,
        subject: input.subject,
        status: "queued",
        tags: input.tags ?? [],
        metadata: input.metadata ?? {},
        errorMessage: "",
        openCount: 0,
        uniqueOpenCount: 0,
        clickCount: 0,
        sentAt: null,
        deliveredAt: null,
        firstOpenedAt: null,
        lastOpenedAt: null,
        firstClickedAt: null,
        bouncedAt: null,
        createdAt: now,
      };

      await options.store.saveMessage(message, links);

      const textFallback = input.text || (input.html ? stripHtmlToText(input.html) : input.subject);
      const headers: Record<string, string> = {
        ...filterCloudflareHeaders(input.headers),
        "X-Mailtrace-ID": messageId,
        "X-Mailtrace-Project": project.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 128),
      };

      try {
        const sent = await options.emailBinding.send({
          from,
          to: [recipient],
          ...(input.cc?.length ? { cc: input.cc } : {}),
          ...(input.bcc?.length ? { bcc: input.bcc } : {}),
          ...(input.replyTo ? { replyTo: input.replyTo } : {}),
          subject: input.subject,
          text: textFallback,
          ...(trackedHtml ? { html: trackedHtml } : {}),
          headers,
        });

        const providerMessageId = normalizeCloudflareMessageId(sent?.messageId);
        await options.store.updateMessageSent(messageId, providerMessageId, new Date().toISOString());

        results.push({
          to: toEmail,
          messageId,
          providerMessageId,
          trackingToken,
          pixelUrl,
          status: "sent",
        });
      } catch (err) {
        const errorMessage = err instanceof Error ? err.message : "Cloudflare Email Sending failed";
        await options.store.updateMessageFailed(messageId, errorMessage);
        results.push({
          to: toEmail,
          messageId,
          providerMessageId: "",
          trackingToken,
          pixelUrl,
          status: "failed",
          error: errorMessage,
        });
      }
    }

    return results;
  }

  /** Handles `GET /t/o/:token.gif` open pixel requests. */
  async function handleOpen(rawToken: string, request: Request): Promise<Response> {
    const token = rawToken.replace(/\.gif$/i, "");
    try {
      const msg = await options.store.findByTrackingToken(token);
      if (msg) {
        const uaRaw = request.headers.get("user-agent") || "";
        const ua = classifyUserAgent(uaRaw);
        const ipHash = await hashIp(getClientIp(request), options.secret);
        const alreadyOpened = await options.store.hasOpenByIp(msg.id, ipHash);

        const event: TrackingEvent = {
          id: crypto.randomUUID(),
          messageId: msg.id,
          project: msg.project,
          type: "opened",
          url: "",
          userAgent: uaRaw.slice(0, 500),
          ipHash,
          deviceType: ua.deviceType,
          isBot: ua.isBot,
          isProxy: ua.isProxy,
          proxyName: ua.proxyName,
          rawPayload: {},
          createdAt: new Date().toISOString(),
        };

        await options.store.recordOpen({
          messageId: msg.id,
          project: msg.project,
          event,
          isUnique: !alreadyOpened && !ua.isBot,
        });

        if (options.onEvent) {
          await options.onEvent(event, msg);
        }
      }
    } catch {
      // Never break email rendering if storage fails transiently
    }

    return gifResponse();
  }

  /** Handles `GET /t/c/:token` click redirect requests. */
  async function handleClick(token: string, request: Request): Promise<Response> {
    const link = await options.store.findLink(token);
    if (!link || !isSafeHttpUrl(link.originalUrl)) {
      return new Response("Tracking link not found", { status: 404 });
    }

    try {
      const msg = await options.store.findById(link.messageId);
      if (msg) {
        const uaRaw = request.headers.get("user-agent") || "";
        const ua = classifyUserAgent(uaRaw);
        const ipHash = await hashIp(getClientIp(request), options.secret);

        const event: TrackingEvent = {
          id: crypto.randomUUID(),
          messageId: msg.id,
          project: msg.project,
          type: "clicked",
          url: link.originalUrl,
          userAgent: uaRaw.slice(0, 500),
          ipHash,
          deviceType: ua.deviceType,
          isBot: ua.isBot,
          isProxy: ua.isProxy,
          proxyName: ua.proxyName,
          rawPayload: {},
          createdAt: new Date().toISOString(),
        };

        await options.store.recordClick({
          linkToken: link.token,
          messageId: msg.id,
          project: msg.project,
          event,
        });

        if (options.onEvent) {
          await options.onEvent(event, msg);
        }
      }
    } catch {
      // Always redirect the user even if event recording fails
    }

    return Response.redirect(link.originalUrl, 302);
  }

  /**
   * Handles Cloudflare Email Service delivery events delivered via Cloudflare Queues
   * (`cf.email.sending.message.delivered`, `bounced`, `complained`, `deferred`, `rejected`, `failed`).
   */
  async function handleQueueEvent(queueEvent: CloudflareEmailQueueEvent): Promise<{ matched: boolean; applied: boolean }> {
    const providerMessageId = normalizeCloudflareMessageId(queueEvent.payload?.messageId);
    if (!providerMessageId) return { matched: false, applied: false };

    const msg = await options.store.findByProviderMessageId(providerMessageId);
    if (!msg) return { matched: false, applied: false };

    const kind = (queueEvent.type || "").replace(/^cf\.email\.sending\.message\./, "");
    let status: EmailStatus | null = null;
    let eventType = kind || "unknown";

    switch (kind) {
      case "delivered":
        status = "delivered";
        break;
      case "bounced":
        status = "bounced";
        break;
      case "complained":
        status = "complained";
        break;
      case "rejected":
        status = queueEvent.payload?.rejection?.reason === "suppressed" ? "suppressed" : "failed";
        eventType = status;
        break;
      case "failed":
        status = "failed";
        break;
      case "deferred":
        status = null;
        eventType = "delivery_delayed";
        break;
      default:
        return { matched: true, applied: false };
    }

    const timestamp = queueEvent.metadata?.eventTimestamp || new Date().toISOString();
    const event: TrackingEvent = {
      id: crypto.randomUUID(),
      dedupeKey: queueEvent.payload?.eventId || null,
      messageId: msg.id,
      project: msg.project,
      type: eventType,
      url: "",
      userAgent: "",
      ipHash: "",
      deviceType: "",
      isBot: false,
      isProxy: false,
      proxyName: "",
      rawPayload: queueEvent as unknown as Record<string, unknown>,
      createdAt: timestamp,
    };

    const applied = await options.store.recordDeliveryEvent({
      messageId: msg.id,
      project: msg.project,
      status,
      timestamp,
      event,
    });

    if (applied && options.onEvent) {
      await options.onEvent(event, msg);
    }

    return { matched: true, applied };
  }

  /**
   * Drop-in Fetch handler for Cloudflare Workers.
   * Handles `/t/o/:token.gif`, `/t/c/:token`, `/health`, and (when `apiKey` is set)
   * `POST /api/send`, `GET /api/messages`, `GET /api/messages/:id`, `GET /api/stats`.
   */
  async function handleRequest(request: Request): Promise<Response | null> {
    const url = new URL(request.url);
    const { pathname } = url;

    if (request.method === "GET" && pathname === "/health") {
      return jsonResponse({ ok: true, runtime: "cloudflare-workers", service: "@mailtrace/cloudflare" });
    }

    const openMatch = pathname.match(/^\/t\/o\/([^/]+)$/);
    if (request.method === "GET" && openMatch) {
      return handleOpen(decodeURIComponent(openMatch[1]), request);
    }

    const clickMatch = pathname.match(/^\/t\/c\/([^/]+)$/);
    if (request.method === "GET" && clickMatch) {
      return handleClick(decodeURIComponent(clickMatch[1]), request);
    }

    if (pathname.startsWith("/api/")) {
      if (!options.apiKey) {
        return jsonResponse({ error: "API endpoints disabled (set apiKey to enable)" }, 403);
      }
      const auth = request.headers.get("authorization") || "";
      if (auth !== `Bearer ${options.apiKey}`) {
        return jsonResponse({ error: "Unauthorized" }, 401);
      }

      if (request.method === "POST" && pathname === "/api/send") {
        const body = (await request.json().catch(() => null)) as SendTrackedEmailInput | null;
        if (!body || !body.to || !body.subject) {
          return jsonResponse({ error: "Missing required fields: to, subject" }, 422);
        }
        const results = await send(body);
        return jsonResponse({ ok: results.every((r) => r.status === "sent"), results });
      }

      if (request.method === "GET" && pathname === "/api/stats") {
        const stats = await options.store.getStats(url.searchParams.get("project") || undefined);
        return jsonResponse(stats);
      }

      if (request.method === "GET" && pathname === "/api/messages") {
        const messages = await options.store.listMessages({
          project: url.searchParams.get("project") || undefined,
          status: url.searchParams.get("status") || undefined,
          limit: Number(url.searchParams.get("limit") || 50),
        });
        return jsonResponse({ messages });
      }

      const msgMatch = pathname.match(/^\/api\/messages\/([^/]+)$/);
      if (request.method === "GET" && msgMatch) {
        const id = decodeURIComponent(msgMatch[1]);
        const message = await options.store.findById(id);
        if (!message) return jsonResponse({ error: "Message not found" }, 404);
        const [events, links] = await Promise.all([
          options.store.listEvents(id),
          options.store.listLinks(id),
        ]);
        return jsonResponse({ message, events, links });
      }
    }

    return null;
  }

  return {
    send,
    handleOpen,
    handleClick,
    handleQueueEvent,
    handleRequest,
    getMessage: (id: string) => options.store.findById(id),
    listMessages: (filter?: { project?: string; status?: string; limit?: number }) =>
      options.store.listMessages(filter),
    listEvents: (messageId: string) => options.store.listEvents(messageId),
    listLinks: (messageId: string) => options.store.listLinks(messageId),
    getStats: (project?: string) => options.store.getStats(project),
  };
}
