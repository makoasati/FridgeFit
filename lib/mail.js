// Email helpers shared by Gmail connect, the forwarding inbox and Outlook connect. Pure functions only
// (no network), so they're easy to test.

/* ------------------------------ text ------------------------------ */

export function htmlToText(html) {
  return String(html || "")
    .replace(/<(style|script|head)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|tr|li|h\d|table)>/gi, "\n")
    .replace(/<\/t[dh]>/gi, "  ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&#39;|&rsquo;|&lsquo;/g, "'").replace(/&quot;|&ldquo;|&rdquo;/g, '"').replace(/&#\d+;/g, " ")
    .replace(/[ \t]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n\s*\n+/g, "\n")
    .trim();
}

// The readable text of a Gmail API message (format=full). Many store emails have a thin plain-text
// part, so the HTML wins when it carries clearly more.
export function gmailMessageText(message) {
  const parts = [];
  const walk = (part) => {
    if (part.body?.data) parts.push(part);
    (part.parts || []).forEach(walk);
  };
  walk(message.payload || {});
  const decode = (data) => Buffer.from(data.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8");
  const plain = parts.find((p) => p.mimeType === "text/plain");
  const html = parts.find((p) => p.mimeType === "text/html");
  const plainText = plain ? decode(plain.body.data) : "";
  const htmlText = html ? htmlToText(decode(html.body.data)) : "";
  return (htmlText.length > plainText.length * 1.5 ? htmlText : plainText || htmlText || message.snippet || "").slice(0, 12000);
}

export function gmailHeader(message, name) {
  const h = (message.payload?.headers || []).find((x) => x.name.toLowerCase() === name.toLowerCase());
  return h ? h.value : "";
}

/* ------------------------------ who sent it ------------------------------ */

export function addressesIn(value) {
  return [...new Set((String(value || "").match(/[A-Z0-9._%+'-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi) || []).map((a) => a.toLowerCase()))];
}

// Gmail stamps each incoming email with Authentication-Results. "dmarc=pass ... header.from=example.com"
// means the From address really belongs to that domain: it can't be forged.
export function fromIsAuthentic(message) {
  const from = addressesIn(gmailHeader(message, "From"))[0];
  if (!from) return false;
  const domain = from.split("@")[1];
  const results = (message.payload?.headers || []).filter((h) => h.name.toLowerCase() === "authentication-results").map((h) => h.value.toLowerCase());
  return results.some((r) => /\bdmarc=pass\b/.test(r) && new RegExp(`header\\.from=${domain.replace(/\./g, "\\.")}\\b`).test(r));
}

// Every address that could be the person who forwarded this email:
//   - a manual forward comes From them
//   - Gmail auto-forwarding keeps the store as From and adds X-Forwarded-For: <them> <inbox>
//   - Outlook "redirect" rules add Resent-From
export function forwarderCandidates(message) {
  return [...new Set(["From", "X-Forwarded-For", "Resent-From", "X-Original-From", "Sender"]
    .flatMap((h) => addressesIn(gmailHeader(message, h))))];
}

// Which person an inbox email belongs to. `senders` maps address → { userId, verified }.
// Only verified addresses count. Matching by an unverified header (X-Forwarded-For can be typed by anyone)
// can at worst add a fake receipt to someone's review screen, which they confirm before saving; it can't
// show anyone else's email, because reading requires a verified address of your own.
export function ownerOf(message, senders, inboxAddress) {
  const inbox = String(inboxAddress || "").toLowerCase();
  for (const a of forwarderCandidates(message)) {
    if (a === inbox) continue;
    const s = senders.get(a);
    if (s && s.verified) return s.userId;
  }
  return null;
}

/* ------------------------------ codes ------------------------------ */

export const newSenderCode = () => `FF-${String(Math.floor(100000 + Math.random() * 900000))}`;

// A sender confirmation: an email whose subject contains the code shown in the app, really sent from
// the address being added (checked with fromIsAuthentic by the caller).
export function senderCodeIn(message) {
  const m = /\bFF-(\d{6})\b/i.exec(gmailHeader(message, "Subject"));
  return m ? `FF-${m[1]}` : null;
}

// Gmail's own email when someone sets up automatic forwarding to the inbox:
//   From: forwarding-noreply@google.com
//   Subject: (#123456789) Gmail Forwarding Confirmation - Receive Mail from person@gmail.com
export function gmailForwardingConfirmation(message) {
  const from = addressesIn(gmailHeader(message, "From"))[0];
  if (from !== "forwarding-noreply@google.com") return null;
  const subject = gmailHeader(message, "Subject");
  const code = /#(\d{6,12})/.exec(subject);
  const who = addressesIn(subject)[0];
  return code && who ? { code: code[1], forAddress: who } : null;
}

/* ------------------------------ Outlook (Microsoft Graph) ------------------------------ */

export const OUTLOOK_SCOPES = "openid email offline_access User.Read Mail.Read";
const MS_BASE = "https://login.microsoftonline.com/common/oauth2/v2.0";

export function outlookAuthorizeUrl({ clientId, redirectUri, state }) {
  const q = new URLSearchParams({ client_id: clientId, response_type: "code", redirect_uri: redirectUri, response_mode: "query", scope: OUTLOOK_SCOPES, state, prompt: "select_account" });
  return `${MS_BASE}/authorize?${q}`;
}
export const OUTLOOK_TOKEN_URL = `${MS_BASE}/token`;

const GROCERY = /grocery|groceries|instacart|whole foods|trader joe|amazon fresh|jewel|mariano|kroger|target|walmart|costco|aldi|safeway|publix|wegmans|heb\b|h-e-b|sprouts|meijer|shipt|gopuff|doordash|ubereats|uber eats|fresh direct|freshdirect|thrive market|hellofresh|blue apron/i;
const RECEIPTISH = /receipt|order|delivered|delivery|purchase|invoice|your items/i;

// Outlook search can't reliably filter by date in one query, so: search broadly, then keep grocery
// receipts from the last `days` days here.
export function pickOutlookReceipts(messages, { days = 21, max = 5, now = Date.now() } = {}) {
  const since = now - days * 864e5;
  return messages
    .filter((m) => Date.parse(m.receivedDateTime || 0) >= since)
    .filter((m) => {
      const from = `${m.from?.emailAddress?.name || ""} ${m.from?.emailAddress?.address || ""}`;
      return RECEIPTISH.test(m.subject || "") && (GROCERY.test(from) || GROCERY.test(m.subject || "") || GROCERY.test(m.bodyPreview || ""));
    })
    .sort((a, b) => Date.parse(b.receivedDateTime) - Date.parse(a.receivedDateTime))
    .slice(0, max);
}

export function outlookMessageText(m) {
  const body = m.body || {};
  const text = body.contentType === "text" ? String(body.content || "") : htmlToText(body.content || "");
  return (text || m.bodyPreview || "").slice(0, 12000);
}
