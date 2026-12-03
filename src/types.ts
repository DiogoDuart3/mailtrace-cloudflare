export type CloudflareAddress = string | { email: string; name: string };

/**
 * Cloudflare Email Service Workers `send_email` binding interface.
 * @see https://developers.cloudflare.com/email-service/api/send-emails/workers-api/
 */
export interface CloudflareSendEmailBinding {
  send(message: {
    from: CloudflareAddress;
    to: CloudflareAddress[];
    cc?: CloudflareAddress[];
    bcc?: CloudflareAddress[];
    replyTo?: CloudflareAddress;
    subject: string;
    text: string;
    html?: string;
    headers?: Record<string, string>;
  }): Promise<{ messageId: string }>;
}

/**
 * Cloudflare Email Service delivery event payload received via Cloudflare Queues.
 */
export interface CloudflareEmailQueueEvent {
  type?: string;
  metadata?: {
    eventTimestamp?: string;
  };
  payload?: {
    eventId?: string;
    messageId?: string;
    bounce?: { type?: string };
    rejection?: { reason?: string };
  };
}

/** Minimal Cloudflare D1 interface so this library needs no @cloudflare/workers-types dependency. */
export interface D1PreparedStatementLike {
  bind(...values: unknown[]): D1PreparedStatementLike;
  first<T = Record<string, unknown>>(): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<{ results: T[] }>;
  run(): Promise<{ success: boolean; meta?: { changes?: number } }>;
}

export interface D1DatabaseLike {
  prepare(query: string): D1PreparedStatementLike;
  batch<T = unknown>(statements: D1PreparedStatementLike[]): Promise<T[]>;
}

export type EmailStatus =
  | "queued"
  | "sent"
  | "delivered"
  | "opened"
  | "clicked"
  | "bounced"
  | "complained"
  | "suppressed"
  | "failed";

export interface TrackedMessage {
  id: string;
  project: string;
  trackingToken: string;
  providerMessageId: string;
  from: string;
  to: string;
  subject: string;
  status: EmailStatus;
  tags: string[];
  metadata: Record<string, unknown>;
  errorMessage: string;
  openCount: number;
  uniqueOpenCount: number;
  clickCount: number;
  sentAt: string | null;
  deliveredAt: string | null;
  firstOpenedAt: string | null;
  lastOpenedAt: string | null;
  firstClickedAt: string | null;
  bouncedAt: string | null;
  createdAt: string;
}

export interface TrackedLink {
  token: string;
  messageId: string;
  originalUrl: string;
  clickCount: number;
  createdAt: string;
}

export interface TrackingEvent {
  id: string;
  dedupeKey?: string | null;
  messageId: string;
  project: string;
  type: string;
  url: string;
  userAgent: string;
  ipHash: string;
  deviceType: string;
  isBot: boolean;
  isProxy: boolean;
  proxyName: string;
  rawPayload: Record<string, unknown>;
  createdAt: string;
}

export interface MailtraceStats {
  total: number;
  delivered: number;
  opened: number;
  clicked: number;
  bounced: number;
  failed: number;
  openRate: number;
  clickRate: number;
}

export interface MailtraceStore {
  saveMessage(message: TrackedMessage, links: TrackedLink[]): Promise<void>;
  updateMessageSent(id: string, providerMessageId: string, sentAt: string): Promise<void>;
  updateMessageFailed(id: string, errorMessage: string): Promise<void>;
  findById(id: string): Promise<TrackedMessage | null>;
  findByTrackingToken(token: string): Promise<TrackedMessage | null>;
  findByProviderMessageId(providerMessageId: string): Promise<TrackedMessage | null>;
  findLink(token: string): Promise<TrackedLink | null>;
  hasOpenByIp(messageId: string, ipHash: string): Promise<boolean>;
  recordOpen(params: {
    messageId: string;
    project: string;
    event: TrackingEvent;
    isUnique: boolean;
  }): Promise<void>;
  recordClick(params: {
    linkToken: string;
    messageId: string;
    project: string;
    event: TrackingEvent;
  }): Promise<void>;
  recordDeliveryEvent(params: {
    messageId: string;
    project: string;
    status: EmailStatus | null;
    timestamp: string;
    event: TrackingEvent;
  }): Promise<boolean>;
  listMessages(filter?: { project?: string; status?: string; limit?: number }): Promise<TrackedMessage[]>;
  listEvents(messageId: string): Promise<TrackingEvent[]>;
  listLinks(messageId: string): Promise<TrackedLink[]>;
  getStats(project?: string): Promise<MailtraceStats>;
}

export interface SendTrackedEmailInput {
  project?: string;
  from?: CloudflareAddress;
  to: CloudflareAddress | CloudflareAddress[];
  cc?: CloudflareAddress[];
  bcc?: CloudflareAddress[];
  replyTo?: CloudflareAddress;
  subject: string;
  html?: string;
  text?: string;
  headers?: Record<string, string>;
  tags?: string[];
  metadata?: Record<string, unknown>;
  trackOpens?: boolean;
  trackClicks?: boolean;
}

export interface SendTrackedEmailResult {
  to: string;
  messageId: string;
  providerMessageId: string;
  trackingToken: string;
  pixelUrl: string | null;
  status: "sent" | "failed";
  error?: string;
}

export interface MailtraceCloudflareOptions {
  /** Cloudflare Workers `send_email` binding (e.g. `env.EMAIL`). */
  emailBinding: CloudflareSendEmailBinding;
  /** Storage adapter (use `new D1MailtraceStore(env.DB)` or `new MemoryMailtraceStore()`). */
  store: MailtraceStore;
  /** Public base URL where `/t/o/...` and `/t/c/...` are served (e.g. `https://track.yourdomain.com`). */
  trackingBaseUrl: string;
  /** Secret salt used to hash client IPs (never store raw IPs). */
  secret: string;
  /** Default sender address if `from` is omitted in `send()`. */
  defaultFrom?: CloudflareAddress;
  /** Default tracking behavior (both default to true). */
  trackOpens?: boolean;
  trackClicks?: boolean;
  /** Optional API key required for `/api/*` endpoints when using `handleRequest()`. */
  apiKey?: string;
  /** Optional callback fired on every open/click/delivery/bounce event. */
  onEvent?: (event: TrackingEvent, message: TrackedMessage) => void | Promise<void>;
}
