// 43-byte 1x1 transparent GIF (pure Uint8Array for Cloudflare Workers)
export const TRANSPARENT_GIF = new Uint8Array([
  71, 73, 70, 56, 57, 97, 1, 0, 1, 0, 128, 0, 0, 0, 0, 0, 255, 255, 255, 33, 249, 4, 1, 0, 0, 0, 0, 44, 0, 0, 0, 0, 1,
  0, 1, 0, 0, 2, 1, 68, 0, 59,
]);

export interface RewrittenLink {
  token: string;
  originalUrl: string;
}

export interface RewriteResult {
  html: string;
  pixelUrl: string | null;
  links: RewrittenLink[];
}

export interface UserAgentInfo {
  deviceType: "desktop" | "mobile" | "tablet" | "proxy" | "bot" | "unknown";
  isBot: boolean;
  isProxy: boolean;
  proxyName: string;
}

const BOT_PATTERNS = [
  /barracuda/i,
  /proofpoint/i,
  /mimecast/i,
  /safelinks/i,
  /microsoft office protocol discovery/i,
  /ms-office/i,
  /curl\//i,
  /python-requests/i,
  /go-http-client/i,
  /headlesschrome/i,
  /bot\b/i,
  /crawler/i,
  /spider/i,
  /facebookexternalhit/i,
  /slackbot/i,
  /whatsapp/i,
  /telegrambot/i,
];

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function generateToken(byteLength = 18): string {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  return bytesToBase64Url(bytes);
}

export async function hashIp(ip: string, secret: string): Promise<string> {
  if (!ip) return "";
  const data = new TextEncoder().encode(`${secret}:${ip}`);
  const digest = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(digest).slice(0, 8))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export function isSafeHttpUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

export function classifyUserAgent(uaRaw: string): UserAgentInfo {
  const ua = (uaRaw || "").trim();
  if (!ua) return { deviceType: "unknown", isBot: false, isProxy: false, proxyName: "" };

  if (/GoogleImageProxy/i.test(ua)) {
    return { deviceType: "proxy", isBot: false, isProxy: true, proxyName: "Gmail Image Proxy" };
  }
  if (/^Mozilla\/5\.0$/i.test(ua) || /AppleMail/i.test(ua)) {
    return { deviceType: "proxy", isBot: false, isProxy: true, proxyName: "Apple Mail Proxy" };
  }
  if (/YahooMailProxy/i.test(ua)) {
    return { deviceType: "proxy", isBot: false, isProxy: true, proxyName: "Yahoo Mail Proxy" };
  }
  if (BOT_PATTERNS.some((p) => p.test(ua))) {
    return { deviceType: "bot", isBot: true, isProxy: false, proxyName: "" };
  }
  if (/ipad|tablet|playbook|silk/i.test(ua)) {
    return { deviceType: "tablet", isBot: false, isProxy: false, proxyName: "" };
  }
  if (/mobile|iphone|ipod|android.*mobile|windows phone/i.test(ua)) {
    return { deviceType: "mobile", isBot: false, isProxy: false, proxyName: "" };
  }
  if (/macintosh|windows nt|linux x86_64|x11|cros/i.test(ua)) {
    return { deviceType: "desktop", isBot: false, isProxy: false, proxyName: "" };
  }
  return { deviceType: "unknown", isBot: false, isProxy: false, proxyName: "" };
}

function decodeHtmlEntities(str: string): string {
  return str
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">");
}

function encodeHtmlAttr(str: string): string {
  return str.replace(/&/g, "&amp;").replace(/"/g, "&quot;");
}

export function stripHtmlToText(html: string): string {
  return html
    .replace(/<style[\s\S]*?<\/style>/gi, "")
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function rewriteHtmlForTracking(options: {
  html: string;
  trackingBaseUrl: string;
  openToken: string;
  trackOpens: boolean;
  trackClicks: boolean;
}): RewriteResult {
  const baseUrl = options.trackingBaseUrl.replace(/\/+$/, "");
  let html = options.html;
  const links: RewrittenLink[] = [];

  if (options.trackClicks) {
    const urlToToken = new Map<string, string>();
    html = html.replace(
      /<a\b([^>]*?)\bhref=(["'])([^"']+)\2([^>]*)>/gi,
      (fullMatch, before: string, quote: string, rawHref: string, after: string) => {
        if (/data-no-track/i.test(`${before} ${after}`)) return fullMatch;
        const decodedUrl = decodeHtmlEntities(rawHref.trim());
        if (!isSafeHttpUrl(decodedUrl) || decodedUrl.startsWith(`${baseUrl}/t/`)) return fullMatch;

        let token = urlToToken.get(decodedUrl);
        if (!token) {
          token = generateToken(14);
          urlToToken.set(decodedUrl, token);
          links.push({ token, originalUrl: decodedUrl });
        }
        return `<a${before}href=${quote}${encodeHtmlAttr(`${baseUrl}/t/c/${token}`)}${quote}${after}>`;
      },
    );
  }

  let pixelUrl: string | null = null;
  if (options.trackOpens) {
    pixelUrl = `${baseUrl}/t/o/${options.openToken}.gif`;
    const pixelTag = `<img src="${encodeHtmlAttr(pixelUrl)}" alt="" width="1" height="1" style="display:block;width:1px;height:1px;border:0;opacity:0;" />`;
    html = /<\/body>/i.test(html) ? html.replace(/<\/body>/i, `${pixelTag}</body>`) : `${html}\n${pixelTag}`;
  }

  return { html, pixelUrl, links };
}
