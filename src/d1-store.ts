import type {
  D1DatabaseLike,
  EmailStatus,
  MailtraceStats,
  MailtraceStore,
  TrackedLink,
  TrackedMessage,
  TrackingEvent,
} from "./types";

interface DbMessageRow {
  id: string;
  project: string;
  tracking_token: string;
  provider_message_id: string;
  from_email: string;
  to_email: string;
  subject: string;
  status: EmailStatus;
  tags: string;
  metadata: string;
  error_message: string;
  open_count: number;
  unique_open_count: number;
  click_count: number;
  sent_at: string | null;
  delivered_at: string | null;
  first_opened_at: string | null;
  last_opened_at: string | null;
  first_clicked_at: string | null;
  bounced_at: string | null;
  created_at: string;
}

interface DbEventRow {
  id: string;
  dedupe_key: string | null;
  message_id: string;
  project: string;
  type: string;
  url: string;
  user_agent: string;
  ip_hash: string;
  device_type: string;
  is_bot: number;
  is_proxy: number;
  proxy_name: string;
  raw_payload: string;
  created_at: string;
}

interface DbLinkRow {
  token: string;
  message_id: string;
  original_url: string;
  click_count: number;
  created_at: string;
}

function mapMessage(row: DbMessageRow): TrackedMessage {
  return {
    id: row.id,
    project: row.project,
    trackingToken: row.tracking_token,
    providerMessageId: row.provider_message_id,
    from: row.from_email,
    to: row.to_email,
    subject: row.subject,
    status: row.status,
    tags: JSON.parse(row.tags || "[]") as string[],
    metadata: JSON.parse(row.metadata || "{}") as Record<string, unknown>,
    errorMessage: row.error_message,
    openCount: Number(row.open_count || 0),
    uniqueOpenCount: Number(row.unique_open_count || 0),
    clickCount: Number(row.click_count || 0),
    sentAt: row.sent_at,
    deliveredAt: row.delivered_at,
    firstOpenedAt: row.first_opened_at,
    lastOpenedAt: row.last_opened_at,
    firstClickedAt: row.first_clicked_at,
    bouncedAt: row.bounced_at,
    createdAt: row.created_at,
  };
}

function mapEvent(row: DbEventRow): TrackingEvent {
  return {
    id: row.id,
    dedupeKey: row.dedupe_key,
    messageId: row.message_id,
    project: row.project,
    type: row.type,
    url: row.url,
    userAgent: row.user_agent,
    ipHash: row.ip_hash,
    deviceType: row.device_type,
    isBot: Boolean(row.is_bot),
    isProxy: Boolean(row.is_proxy),
    proxyName: row.proxy_name,
    rawPayload: JSON.parse(row.raw_payload || "{}") as Record<string, unknown>,
    createdAt: row.created_at,
  };
}

function mapLink(row: DbLinkRow): TrackedLink {
  return {
    token: row.token,
    messageId: row.message_id,
    originalUrl: row.original_url,
    clickCount: Number(row.click_count || 0),
    createdAt: row.created_at,
  };
}

/**
 * Cloudflare D1 storage adapter for @mailtrace/cloudflare.
 */
export class D1MailtraceStore implements MailtraceStore {
  constructor(private readonly db: D1DatabaseLike) {}

  async saveMessage(message: TrackedMessage, links: TrackedLink[]): Promise<void> {
    const stmts = [
      this.db
        .prepare(
          `INSERT INTO mailtrace_messages (
            id, project, tracking_token, provider_message_id, from_email, to_email, subject, status, tags, metadata, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          message.id,
          message.project,
          message.trackingToken,
          message.providerMessageId,
          message.from,
          message.to,
          message.subject,
          message.status,
          JSON.stringify(message.tags),
          JSON.stringify(message.metadata),
          message.createdAt,
        ),
      ...links.map((link) =>
        this.db
          .prepare(
            "INSERT INTO mailtrace_links (token, message_id, original_url, click_count, created_at) VALUES (?, ?, ?, 0, ?)",
          )
          .bind(link.token, link.messageId, link.originalUrl, link.createdAt),
      ),
    ];
    await this.db.batch(stmts);
  }

  async updateMessageSent(id: string, providerMessageId: string, sentAt: string): Promise<void> {
    await this.db
      .prepare("UPDATE mailtrace_messages SET status = 'sent', provider_message_id = ?, sent_at = ? WHERE id = ?")
      .bind(providerMessageId, sentAt, id)
      .run();
  }

  async updateMessageFailed(id: string, errorMessage: string): Promise<void> {
    await this.db
      .prepare("UPDATE mailtrace_messages SET status = 'failed', error_message = ? WHERE id = ?")
      .bind(errorMessage.slice(0, 1000), id)
      .run();
  }

  async findById(id: string): Promise<TrackedMessage | null> {
    const row = await this.db.prepare("SELECT * FROM mailtrace_messages WHERE id = ?").bind(id).first<DbMessageRow>();
    return row ? mapMessage(row) : null;
  }

  async findByTrackingToken(token: string): Promise<TrackedMessage | null> {
    const row = await this.db
      .prepare("SELECT * FROM mailtrace_messages WHERE tracking_token = ?")
      .bind(token)
      .first<DbMessageRow>();
    return row ? mapMessage(row) : null;
  }

  async findByProviderMessageId(providerMessageId: string): Promise<TrackedMessage | null> {
    const row = await this.db
      .prepare("SELECT * FROM mailtrace_messages WHERE provider_message_id = ?")
      .bind(providerMessageId)
      .first<DbMessageRow>();
    return row ? mapMessage(row) : null;
  }

  async findLink(token: string): Promise<TrackedLink | null> {
    const row = await this.db
      .prepare("SELECT * FROM mailtrace_links WHERE token = ?")
      .bind(token)
      .first<DbLinkRow>();
    return row ? mapLink(row) : null;
  }

  async hasOpenByIp(messageId: string, ipHash: string): Promise<boolean> {
    if (!ipHash) return false;
    const row = await this.db
      .prepare("SELECT id FROM mailtrace_events WHERE message_id = ? AND type = 'opened' AND ip_hash = ? LIMIT 1")
      .bind(messageId, ipHash)
      .first();
    return Boolean(row);
  }

  async recordOpen(params: {
    messageId: string;
    project: string;
    event: TrackingEvent;
    isUnique: boolean;
  }): Promise<void> {
    const e = params.event;
    await this.db.batch([
      this.db
        .prepare(
          `INSERT INTO mailtrace_events (
            id, dedupe_key, message_id, project, type, url, user_agent, ip_hash, device_type, is_bot, is_proxy, proxy_name, raw_payload, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          e.id,
          e.dedupeKey ?? null,
          e.messageId,
          e.project,
          e.type,
          e.url,
          e.userAgent,
          e.ipHash,
          e.deviceType,
          e.isBot ? 1 : 0,
          e.isProxy ? 1 : 0,
          e.proxyName,
          JSON.stringify(e.rawPayload),
          e.createdAt,
        ),
      this.db
        .prepare(
          `UPDATE mailtrace_messages
           SET open_count = open_count + 1,
               unique_open_count = unique_open_count + ?,
               first_opened_at = COALESCE(first_opened_at, ?),
               last_opened_at = ?,
               status = CASE WHEN status IN ('clicked', 'bounced', 'complained') THEN status ELSE 'opened' END
           WHERE id = ?`,
        )
        .bind(params.isUnique ? 1 : 0, e.createdAt, e.createdAt, params.messageId),
    ]);
  }

  async recordClick(params: {
    linkToken: string;
    messageId: string;
    project: string;
    event: TrackingEvent;
  }): Promise<void> {
    const e = params.event;
    await this.db.batch([
      this.db
        .prepare(
          `INSERT INTO mailtrace_events (
            id, dedupe_key, message_id, project, type, url, user_agent, ip_hash, device_type, is_bot, is_proxy, proxy_name, raw_payload, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          e.id,
          e.dedupeKey ?? null,
          e.messageId,
          e.project,
          e.type,
          e.url,
          e.userAgent,
          e.ipHash,
          e.deviceType,
          e.isBot ? 1 : 0,
          e.isProxy ? 1 : 0,
          e.proxyName,
          JSON.stringify(e.rawPayload),
          e.createdAt,
        ),
      this.db
        .prepare("UPDATE mailtrace_links SET click_count = click_count + 1 WHERE token = ?")
        .bind(params.linkToken),
      this.db
        .prepare(
          `UPDATE mailtrace_messages
           SET click_count = click_count + 1,
               first_clicked_at = COALESCE(first_clicked_at, ?),
               status = 'clicked'
           WHERE id = ?`,
        )
        .bind(e.createdAt, params.messageId),
    ]);
  }

  async recordDeliveryEvent(params: {
    messageId: string;
    project: string;
    status: EmailStatus | null;
    timestamp: string;
    event: TrackingEvent;
  }): Promise<boolean> {
    const e = params.event;
    const insertRes = await this.db
      .prepare(
        `INSERT OR IGNORE INTO mailtrace_events (
          id, dedupe_key, message_id, project, type, url, user_agent, ip_hash, device_type, is_bot, is_proxy, proxy_name, raw_payload, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        e.id,
        e.dedupeKey ?? null,
        e.messageId,
        e.project,
        e.type,
        e.url,
        e.userAgent,
        e.ipHash,
        e.deviceType,
        e.isBot ? 1 : 0,
        e.isProxy ? 1 : 0,
        e.proxyName,
        JSON.stringify(e.rawPayload),
        e.createdAt,
      )
      .run();

    if (insertRes.meta?.changes === 0) {
      return false; // Duplicate event
    }

    if (params.status === "delivered") {
      await this.db
        .prepare(
          `UPDATE mailtrace_messages
           SET delivered_at = COALESCE(delivered_at, ?),
               status = CASE WHEN status IN ('opened', 'clicked', 'bounced', 'complained') THEN status ELSE 'delivered' END
           WHERE id = ?`,
        )
        .bind(params.timestamp, params.messageId)
        .run();
    } else if (params.status === "bounced" || params.status === "complained" || params.status === "suppressed" || params.status === "failed") {
      await this.db
        .prepare(
          `UPDATE mailtrace_messages
           SET bounced_at = COALESCE(bounced_at, ?),
               status = ?
           WHERE id = ?`,
        )
        .bind(params.timestamp, params.status, params.messageId)
        .run();
    }

    return true;
  }

  async listMessages(filter?: { project?: string; status?: string; limit?: number }): Promise<TrackedMessage[]> {
    const conditions: string[] = [];
    const binds: unknown[] = [];
    if (filter?.project) {
      conditions.push("project = ?");
      binds.push(filter.project);
    }
    if (filter?.status) {
      conditions.push("status = ?");
      binds.push(filter.status);
    }
    const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
    const limit = Math.min(filter?.limit ?? 50, 200);
    const { results } = await this.db
      .prepare(`SELECT * FROM mailtrace_messages ${where} ORDER BY created_at DESC LIMIT ?`)
      .bind(...binds, limit)
      .all<DbMessageRow>();
    return results.map(mapMessage);
  }

  async listEvents(messageId: string): Promise<TrackingEvent[]> {
    const { results } = await this.db
      .prepare("SELECT * FROM mailtrace_events WHERE message_id = ? ORDER BY created_at DESC")
      .bind(messageId)
      .all<DbEventRow>();
    return results.map(mapEvent);
  }

  async listLinks(messageId: string): Promise<TrackedLink[]> {
    const { results } = await this.db
      .prepare("SELECT * FROM mailtrace_links WHERE message_id = ? ORDER BY click_count DESC")
      .bind(messageId)
      .all<DbLinkRow>();
    return results.map(mapLink);
  }

  async getStats(project?: string): Promise<MailtraceStats> {
    const where = project ? "WHERE project = ?" : "";
    const stmt = this.db.prepare(
      `SELECT
        COUNT(*) as total,
        SUM(CASE WHEN delivered_at IS NOT NULL OR status IN ('delivered','opened','clicked') THEN 1 ELSE 0 END) as delivered,
        SUM(CASE WHEN open_count > 0 THEN 1 ELSE 0 END) as opened,
        SUM(CASE WHEN click_count > 0 THEN 1 ELSE 0 END) as clicked,
        SUM(CASE WHEN status IN ('bounced','complained','suppressed') THEN 1 ELSE 0 END) as bounced,
        SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) as failed
       FROM mailtrace_messages ${where}`,
    );
    const row = await (project ? stmt.bind(project) : stmt).first<Record<string, number>>();
    const total = Number(row?.total || 0);
    const opened = Number(row?.opened || 0);
    const clicked = Number(row?.clicked || 0);
    return {
      total,
      delivered: Number(row?.delivered || 0),
      opened,
      clicked,
      bounced: Number(row?.bounced || 0),
      failed: Number(row?.failed || 0),
      openRate: total > 0 ? Number(((opened / total) * 100).toFixed(1)) : 0,
      clickRate: total > 0 ? Number(((clicked / total) * 100).toFixed(1)) : 0,
    };
  }
}

/**
 * In-memory MailtraceStore for unit tests and local development without D1.
 */
export class MemoryMailtraceStore implements MailtraceStore {
  private messages = new Map<string, TrackedMessage>();
  private links = new Map<string, TrackedLink>();
  private events: TrackingEvent[] = [];
  private dedupeKeys = new Set<string>();

  async saveMessage(message: TrackedMessage, links: TrackedLink[]): Promise<void> {
    this.messages.set(message.id, { ...message });
    for (const l of links) this.links.set(l.token, { ...l });
  }

  async updateMessageSent(id: string, providerMessageId: string, sentAt: string): Promise<void> {
    const msg = this.messages.get(id);
    if (!msg) return;
    msg.status = "sent";
    msg.providerMessageId = providerMessageId;
    msg.sentAt = sentAt;
  }

  async updateMessageFailed(id: string, errorMessage: string): Promise<void> {
    const msg = this.messages.get(id);
    if (!msg) return;
    msg.status = "failed";
    msg.errorMessage = errorMessage;
  }

  async findById(id: string): Promise<TrackedMessage | null> {
    return this.messages.get(id) ?? null;
  }

  async findByTrackingToken(token: string): Promise<TrackedMessage | null> {
    for (const msg of this.messages.values()) {
      if (msg.trackingToken === token) return msg;
    }
    return null;
  }

  async findByProviderMessageId(providerMessageId: string): Promise<TrackedMessage | null> {
    for (const msg of this.messages.values()) {
      if (msg.providerMessageId === providerMessageId) return msg;
    }
    return null;
  }

  async findLink(token: string): Promise<TrackedLink | null> {
    return this.links.get(token) ?? null;
  }

  async hasOpenByIp(messageId: string, ipHash: string): Promise<boolean> {
    if (!ipHash) return false;
    return this.events.some((e) => e.messageId === messageId && e.type === "opened" && e.ipHash === ipHash);
  }

  async recordOpen(params: {
    messageId: string;
    project: string;
    event: TrackingEvent;
    isUnique: boolean;
  }): Promise<void> {
    this.events.unshift(params.event);
    const msg = this.messages.get(params.messageId);
    if (!msg) return;
    msg.openCount += 1;
    if (params.isUnique) msg.uniqueOpenCount += 1;
    msg.firstOpenedAt = msg.firstOpenedAt ?? params.event.createdAt;
    msg.lastOpenedAt = params.event.createdAt;
    if (!["clicked", "bounced", "complained"].includes(msg.status)) {
      msg.status = "opened";
    }
  }

  async recordClick(params: {
    linkToken: string;
    messageId: string;
    project: string;
    event: TrackingEvent;
  }): Promise<void> {
    this.events.unshift(params.event);
    const link = this.links.get(params.linkToken);
    if (link) link.clickCount += 1;
    const msg = this.messages.get(params.messageId);
    if (!msg) return;
    msg.clickCount += 1;
    msg.firstClickedAt = msg.firstClickedAt ?? params.event.createdAt;
    msg.status = "clicked";
  }

  async recordDeliveryEvent(params: {
    messageId: string;
    project: string;
    status: EmailStatus | null;
    timestamp: string;
    event: TrackingEvent;
  }): Promise<boolean> {
    if (params.event.dedupeKey) {
      if (this.dedupeKeys.has(params.event.dedupeKey)) return false;
      this.dedupeKeys.add(params.event.dedupeKey);
    }
    this.events.unshift(params.event);
    const msg = this.messages.get(params.messageId);
    if (!msg) return true;
    if (params.status === "delivered") {
      msg.deliveredAt = msg.deliveredAt ?? params.timestamp;
      if (!["opened", "clicked", "bounced", "complained"].includes(msg.status)) {
        msg.status = "delivered";
      }
    } else if (params.status) {
      msg.bouncedAt = msg.bouncedAt ?? params.timestamp;
      msg.status = params.status;
    }
    return true;
  }

  async listMessages(filter?: { project?: string; status?: string; limit?: number }): Promise<TrackedMessage[]> {
    let list = Array.from(this.messages.values());
    if (filter?.project) list = list.filter((m) => m.project === filter.project);
    if (filter?.status) list = list.filter((m) => m.status === filter.status);
    list.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    return list.slice(0, filter?.limit ?? 50);
  }

  async listEvents(messageId: string): Promise<TrackingEvent[]> {
    return this.events.filter((e) => e.messageId === messageId);
  }

  async listLinks(messageId: string): Promise<TrackedLink[]> {
    return Array.from(this.links.values())
      .filter((l) => l.messageId === messageId)
      .sort((a, b) => b.clickCount - a.clickCount);
  }

  async getStats(project?: string): Promise<MailtraceStats> {
    const list = await this.listMessages({ project, limit: 10000 });
    const total = list.length;
    const delivered = list.filter((m) => m.deliveredAt || ["delivered", "opened", "clicked"].includes(m.status)).length;
    const opened = list.filter((m) => m.openCount > 0).length;
    const clicked = list.filter((m) => m.clickCount > 0).length;
    const bounced = list.filter((m) => ["bounced", "complained", "suppressed"].includes(m.status)).length;
    const failed = list.filter((m) => m.status === "failed").length;
    return {
      total,
      delivered,
      opened,
      clicked,
      bounced,
      failed,
      openRate: total > 0 ? Number(((opened / total) * 100).toFixed(1)) : 0,
      clickRate: total > 0 ? Number(((clicked / total) * 100).toFixed(1)) : 0,
    };
  }
}
