// Next-day reminder email (Assignment #4): "How was the Tandoori chicken?" with one-tap ratings.
// The follow-up card in the app only shows if someone opens the app; this brings them back.
// Pure functions only (no network), so they're easy to test. Sending happens in server.js
// through the receipts inbox (FridgeFit's own Gmail address), so there's no paid email service.

const HOUR = 3600_000;
// A meal is due once it's been at least 14 hours (the next day) and at most 48 hours (still remembered).
// The daily run (vercel.json "crons") covers every meal once inside that window.
export const WINDOW = { minHours: 14, maxHours: 48 };

// meals: rows from the meals table (unrated, not followed up, never reminded), newest first.
// profiles: Map of user_id -> { email, reminders }. Returns at most one meal per person, their latest.
export function pickDue(meals, profiles, now = Date.now()) {
  const out = [];
  const seen = new Set();
  for (const m of meals) {
    if (seen.has(m.user_id)) continue;
    const age = now - Date.parse(m.cooked_at);
    if (!(age >= WINDOW.minHours * HOUR && age <= WINDOW.maxHours * HOUR)) continue;
    if (m.rating != null || m.follow_up_done || m.reminded_at) continue;
    const p = profiles.get(m.user_id);
    if (!p || p.reminders === false || !validEmail(p.email) || /@demo\.fridgefit\.app$/i.test(p.email)) continue;
    seen.add(m.user_id);
    out.push({ meal: m, email: p.email.trim() });
  }
  return out;
}

export const validEmail = (e) => /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/.test(String(e || "").trim());

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const STAR_WORDS = { 1: "Didn't like it", 2: "It was OK", 3: "Good", 4: "Really good", 5: "Loved it" };

// links: { rate: (stars) => url, app: url, stop: url }
export function reminderContent({ recipeName, usedItems = [], links }) {
  const dish = String(recipeName || "your meal").replace(/[\r\n\t]+/g, " ").trim().slice(0, 100);
  const subject = `How was the ${dish}?`;
  const used = usedItems.map((i) => i.name).filter(Boolean).slice(0, 4);
  const usedLine = used.length ? `You used up ${listOf(used)}. ` : "";
  const text = [
    `${subject}`,
    "",
    `${usedLine}One tap tells FridgeFit what to suggest next:`,
    ...[5, 4, 3, 2, 1].map((n) => `${n} / 5, ${STAR_WORDS[n]}: ${links.rate(n)}`),
    "",
    `Anything left over or gone bad? Tell us in the app: ${links.app}`,
    "",
    `Don't want these emails? ${links.stop}`,
  ].join("\n");
  const button = (n) =>
    `<a href="${esc(links.rate(n))}" style="display:inline-block;margin:0 4px 8px 0;padding:10px 14px;border:1px solid #d8d9d2;border-radius:8px;color:#294838;text-decoration:none;font-weight:600">${"&#9733;".repeat(n)} <span style="font-weight:400;color:#535b53">${STAR_WORDS[n]}</span></a>`;
  const html = `<!doctype html><html><body style="margin:0;padding:24px;background:#f6f5f0;font-family:system-ui,-apple-system,Segoe UI,sans-serif;color:#202420">
<div style="max-width:480px;margin:0 auto;background:#fff;border-radius:12px;padding:24px">
<p style="margin:0 0 4px;color:#294838;font-weight:700">FridgeFit</p>
<h1 style="margin:0 0 12px;font-size:20px">${esc(subject)}</h1>
<p style="margin:0 0 16px;color:#535b53">${esc(usedLine)}One tap tells FridgeFit what to suggest next.</p>
<div>${[5, 4, 3, 2, 1].map(button).join("<br>")}</div>
<p style="margin:16px 0 0;color:#535b53">Anything left over or gone bad? <a href="${esc(links.app)}" style="color:#294838">Tell us in the app</a>.</p>
<p style="margin:24px 0 0;font-size:12px;color:#8a8f88"><a href="${esc(links.stop)}" style="color:#8a8f88">Stop these emails</a></p>
</div></body></html>`;
  return { subject, text, html };
}

function listOf(names) {
  const lower = names.map((n) => n.charAt(0).toLowerCase() + n.slice(1));
  return lower.length <= 1 ? lower.join("") : `${lower.slice(0, -1).join(", ")} and ${lower.at(-1)}`;
}

// An RFC 822 message for the Gmail API's messages.send (base64url of this string).
export function mimeMessage({ from, to, subject, text, html, boundary = "ff" + Math.random().toString(36).slice(2) }) {
  const b64 = (s) => Buffer.from(s, "utf8").toString("base64").replace(/.{76}/g, "$&\r\n");
  const header = (s) => (/^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${Buffer.from(s, "utf8").toString("base64")}?=`);
  return [
    `From: FridgeFit <${from}>`,
    `To: ${to}`,
    `Subject: ${header(subject)}`,
    "MIME-Version: 1.0",
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
    "",
    `--${boundary}`,
    "Content-Type: text/plain; charset=UTF-8",
    "Content-Transfer-Encoding: base64",
    "",
    b64(text),
    `--${boundary}`,
    "Content-Type: text/html; charset=UTF-8",
    "Content-Transfer-Encoding: base64",
    "",
    b64(html),
    `--${boundary}--`,
    "",
  ].join("\r\n");
}

export const base64url = (s) => Buffer.from(s, "utf8").toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
