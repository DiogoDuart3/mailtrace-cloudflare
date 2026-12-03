export { createMailtrace } from "./client";
export { D1MailtraceStore, MemoryMailtraceStore } from "./d1-store";
export {
  classifyUserAgent,
  generateToken,
  hashIp,
  isSafeHttpUrl,
  rewriteHtmlForTracking,
  stripHtmlToText,
  TRANSPARENT_GIF,
} from "./rewriter";
export type {
  CloudflareAddress,
  CloudflareEmailQueueEvent,
  CloudflareSendEmailBinding,
  D1DatabaseLike,
  D1PreparedStatementLike,
  EmailStatus,
  MailtraceCloudflareOptions,
  MailtraceStats,
  MailtraceStore,
  SendTrackedEmailInput,
  SendTrackedEmailResult,
  TrackedLink,
  TrackedMessage,
  TrackingEvent,
} from "./types";
