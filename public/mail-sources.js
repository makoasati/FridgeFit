/*
 * FridgeFit: two more ways to bring in receipt emails (loaded after scan.js)
 *   1. Forwarding inbox: forward receipts to FridgeFit's own address. Works with any email provider, and
 *      people only share the receipts they send. Each email goes to whoever forwarded it, from an address
 *      they've proven is theirs (their sign-in email counts automatically).
 *   2. Outlook connect: read-only, through Microsoft's sign-in. Open to everyone.
 * Both end on the same review screen as receipts and Gmail (scan.js).
 */

/* ======================= Forwarding inbox ======================= */

const FORWARD = { available: false, address: "", senders: [], admin: null, code: null };

function refreshForwardStatus() {
  if (!location.protocol.startsWith("http")) return Promise.resolve();
  return apiFetch("/api/forward/status").then((r) => (r.ok ? r.json() : {})).then((s) => {
    Object.assign(FORWARD, { available: false, address: "", senders: [], admin: null }, s);
    if (["addGroceries", "forward", "admin"].includes(state.screen)) render();
  }).catch(() => {});
}

function openForward(gmailHowTo = false) {
  log("Setup", `Chose: Forward receipts by email${gmailHowTo ? " (from Gmail)" : ""}`);
  state.scan = newScan("forward");
  state.scan.openGmailHowTo = !!gmailHowTo;
  FORWARD.code = null;
  refreshForwardStatus();
  go("forward");
}

function copyText(text, done) {
  (navigator.clipboard ? navigator.clipboard.writeText(text) : Promise.reject()).then(() => toast(done), () => toast(text));
}

screens.forward = () => {
  const s = state.scan;
  const f = FORWARD;
  const reading = s.stage === "reading";
  const pending = f.senders.filter((x) => !x.verified);
  const verified = f.senders.filter((x) => x.verified);
  const removeLink = (email) => `<button class="link" onclick="removeForwardSender(decodeURIComponent('${encodeURIComponent(email)}'))">Remove</button>`;
  return `
    ${setupProgress(4)}
    <h2>Forward receipts by email</h2>
    <p class="muted">Forward grocery receipts and order emails to this address. Works with Gmail, Outlook, iCloud or any email, and you only share the receipts you send.</p>
    <div class="forward-address">
      <code>${escapeHtml(f.address)}</code>
      <button class="btn ghost small" onclick="copyText(FORWARD.address, 'Address copied.')">Copy</button>
    </div>
    ${s.error ? `<div class="notice warn">${escapeHtml(s.error)}</div>` : ""}
    ${s.notice ? `<div class="notice ok">${escapeHtml(s.notice)}</div>` : ""}
    ${reading
      ? `<div class="loading-card"><div class="spinner"></div><span>Checking for receipts you forwarded...</span></div>`
      : `<button class="btn primary block" onclick="scanForward()">Check for forwarded receipts</button>`}

    <h3 class="section-label">Forward from these addresses</h3>
    ${verified.map((x) => `<div class="sender-row"><span>${icon("check", "sm")}${escapeHtml(x.email)}</span>${f.senders.length > 1 ? removeLink(x.email) : ""}</div>`).join("")}
    ${pending.map((x) => `
      <div class="sender-row pending"><span>${icon("hourglass", "sm")}${escapeHtml(x.email)}</span>${removeLink(x.email)}</div>
      <p class="small-text muted">To confirm it's yours: from <b>${escapeHtml(x.email)}</b>, send an email to the address above with <b>${escapeHtml(x.code)}</b> in the subject, then tap "Check for forwarded receipts".</p>`).join("")}
    <div class="write-in">
      <input id="newSender" class="text-input" type="email" placeholder="Another address you forward from">
      <button class="btn ghost small" onclick="addForwardSender()">Add</button>
    </div>

    <details class="howto" ${s.openGmailHowTo ? "open" : ""}><summary>Forward automatically from Gmail</summary>
      <ol>
        <li>In Gmail on a computer: Settings → See all settings → <b>Forwarding and POP/IMAP</b> → Add a forwarding address → paste the address above.</li>
        <li>Gmail sends us a confirmation code. Get it here: <button class="btn ghost small" onclick="getGmailForwardCode()">Get my code</button>
          ${f.code ? `<div class="notice ok">Your Gmail confirmation code: <b>${escapeHtml(f.code)}</b></div>` : ""}</li>
        <li>Then create a filter for your grocery receipts (for example from Instacart or Walmart, or with "receipt" in the subject) and choose <b>Forward it to</b> the address above. Only matching emails are forwarded.</li>
      </ol></details>
    <details class="howto"><summary>Forward automatically from Outlook</summary>
      <ol><li>Outlook → Settings → Mail → <b>Rules</b> → Add new rule.</li>
        <li>Condition: from your grocery stores, or "receipt" or "order" in the subject. Action: <b>Forward to</b> the address above.</li></ol></details>
    ${reading ? "" : backLink()}`;
};

async function addForwardSender() {
  const email = (document.getElementById("newSender") || {}).value.trim();
  if (!email) return toast("Type the address first.");
  const res = await apiFetch("/api/forward/senders", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email }) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) return toast(data.error || "Couldn't add that address.");
  log("Setup", `Added forwarding address ${email} (${data.verified ? "confirmed" : "waiting for the code email"})`);
  await refreshForwardStatus();
  render();
}

async function removeForwardSender(email) {
  await apiFetch(`/api/forward/senders?email=${encodeURIComponent(email)}`, { method: "DELETE" });
  await refreshForwardStatus();
  render();
}

async function getGmailForwardCode() {
  const res = await apiFetch("/api/forward/gmail-code");
  const data = await res.json().catch(() => ({}));
  if (!res.ok) return toast(data.error || "No code yet. Try again in a minute.");
  FORWARD.code = data.code;
  log("Setup", `Fetched Gmail's forwarding confirmation code for ${data.forAddress}`);
  render();
}

async function scanForward() {
  const s = state.scan;
  Object.assign(s, { stage: "reading", error: "", notice: "" });
  render();
  try {
    const res = await apiFetch("/api/forward/scan", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ today: localDate() }) });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    const confirmed = data.confirmed || [];
    if (confirmed.length) await refreshForwardStatus();
    const useful = data.emails.filter((e) => e.lines && e.lines.length);
    log("AI", `Forwarded receipts: ${data.emails.length} new email(s), ${useful.length} with groceries${confirmed.length ? `; confirmed ${confirmed.join(", ")}` : ""}`);
    if (!useful.length) {
      const notice = confirmed.length ? `Confirmed ${confirmed.join(", ")}. You can forward from it now.` : "";
      const error = data.emails.length ? "The emails you forwarded didn't list any groceries."
        : confirmed.length ? "" : "Nothing new yet. Forward a receipt to the address above, wait a moment, and check again.";
      Object.assign(s, { stage: "pick", notice, error });
      return render();
    }
    s.emails = data.emails;
    useful.forEach((e) => addReceiptLines(s, e.lines, `in your forwarded ${e.store || "grocery"} email`, e.purchaseDate || e.date));
    s.stage = "review";
    go("scanReview");
  } catch (error) {
    log("AI", `Forwarded receipts check failed: ${error.message}`);
    Object.assign(s, { stage: "pick", error: error.message });
    render();
  }
}

/* ======================= Outlook connect (read-only) ======================= */

const OUTLOOK = { configured: false, connected: false, email: "" };

function refreshOutlookStatus() {
  if (!location.protocol.startsWith("http")) return Promise.resolve();
  return apiFetch("/api/outlook/status").then((r) => (r.ok ? r.json() : {})).then((s) => {
    Object.assign(OUTLOOK, s);
    if (["addGroceries", "outlook"].includes(state.screen)) render();
  }).catch(() => {});
}

window.addEventListener("message", (e) => {
  if (e.origin !== location.origin || !e.data) return;
  if (e.data.type === "outlook-connected") refreshOutlookStatus().then(() => log("Setup", `Connected Outlook (${OUTLOOK.email})`));
  if (e.data.type === "gmail-connected") refreshForwardStatus();   // also sent when the admin connects the receipts inbox
});

function openOutlook() {
  log("Setup", "Chose: Connect Outlook (real AI)");
  state.scan = newScan("outlook");
  refreshOutlookStatus().then(() => go("outlook"));
}

screens.outlook = () => {
  const s = state.scan;
  const o = OUTLOOK;
  const body = !o.connected ? `
      <div class="expect-card">
        <div class="expect-row"><span class="expect-icon">${icon("lock")}</span><div><b>Read-only.</b><span>FridgeFit can read your email but can't send, delete or change anything. You can disconnect any time.</span></div></div>
        <div class="expect-row"><span class="expect-icon">${icon("receipt")}</span><div><b>Only grocery receipts and orders.</b><span>We look for receipts and orders from grocery stores and delivery apps from the last 3 weeks, and read only those.</span></div></div>
        <div class="expect-row"><span class="expect-icon">${icon("sparkle")}</span><div><b>Read by AI, then forgotten.</b><span>Matching emails go to our AI provider (Anthropic) to pick out the food. We don't store the email text, use it for ads, sell it, or use it to train AI models.</span></div></div>
      </div>
      <p class="small-text muted">Microsoft will show FridgeFit as an "unverified" app, which is expected for a small app. Personal Outlook and Hotmail accounts work; some work or school accounts may need their IT department's approval. <a href="/privacy.html" target="_blank" rel="noopener">Privacy policy</a></p>
      <button class="btn primary block" onclick="connectOutlook()">Connect Outlook</button>`
    : `
      <div class="notice ok">Connected as ${escapeHtml(o.email || "your Outlook account")}</div>
      ${s.stage === "reading"
        ? `<div class="loading-card"><div class="spinner"></div><span>Looking for grocery receipts and reading them...</span></div>`
        : `<button class="btn primary block" onclick="scanOutlook()">Find my grocery receipts</button>`}
      <button class="link" onclick="disconnectOutlook()">Disconnect Outlook</button>`;
  return `
    ${setupProgress(4)}
    <h2>Connect Outlook</h2>
    <p class="muted">We'll find recent grocery receipts and online orders in your Outlook or Hotmail inbox, and add the perishables to your list.</p>
    ${s.error ? `<div class="notice warn">${escapeHtml(s.error)}</div>` : ""}
    ${body}
    ${s.stage !== "reading" ? backLink() : ""}`;
};

function connectOutlook() {
  const popup = window.open("/auth/outlook", "outlook-sign-in", "width=520,height=700");
  if (!popup) toast("Allow pop-ups for this page so the Microsoft sign-in window can open.");
  log("Setup", "Opened Microsoft sign-in for Outlook");
}

async function disconnectOutlook() {
  await apiFetch("/api/outlook/disconnect", { method: "POST" }).catch(() => {});
  await refreshOutlookStatus();
  log("Setup", "Disconnected Outlook");
  render();
}

async function scanOutlook() {
  const s = state.scan;
  Object.assign(s, { stage: "reading", error: "" });
  render();
  try {
    const res = await apiFetch("/api/outlook/scan", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ today: localDate() }) });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    const useful = data.emails.filter((e) => e.lines && e.lines.length);
    log("AI", `Outlook: ${data.emails.length} matching email(s), ${useful.length} with grocery items`);
    if (!useful.length) {
      const why = data.emails.length ? "The emails we found didn't list any groceries." : "We didn't find grocery receipts or orders from the last 3 weeks.";
      Object.assign(s, { stage: "pick", error: `${why} Try forwarding a receipt or a photo instead.` });
      return render();
    }
    s.emails = data.emails;
    useful.forEach((e) => addReceiptLines(s, e.lines, `in your ${e.store || "grocery"} email`, e.purchaseDate || e.date));
    s.stage = "review";
    go("scanReview");
  } catch (error) {
    log("AI", `Outlook scan failed: ${error.message}`);
    Object.assign(s, { stage: "pick", error: error.message });
    render();
  }
}

/* Cards on "Add your groceries" for these two ways in, shown when they're set up on this server */
function emailSourceCards(real) {
  if (!real) return "";
  return [
    FORWARD.available ? sourceCard({ key: "forward", icon: "forward", onclick: "openForward()",
      title: { first: "Forward receipts by email", again: "Check forwarded receipts" },
      hint: "Soon, FridgeFit will read grocery receipts and order emails from your inbox automatically. For now, forward them to us, by hand or set up once." }) : "",
    OUTLOOK.configured ? sourceCard({ key: "outlook", icon: "inbox", onclick: "openOutlook()",
      title: { first: "Connect Outlook", again: "Scan Outlook again" },
      hint: "Outlook or Hotmail. Finds grocery receipts from the last 3 weeks. Read-only." }) : "",
  ].join("");
}

/* Admin page: the receipts inbox connection (shown inside the Gmail beta admin screen) */
function inboxAdminCard() {
  const a = FORWARD.admin;
  if (!a) return `<p class="small-text muted">Forwarding inbox: set FORWARD_INBOX_ADDRESS and the Google client keys to turn it on.</p>`;
  const days = a.connectedAt ? Math.floor((Date.now() - a.connectedAt) / 864e5) : null;
  return `
    <h3 class="section-label">Receipts inbox</h3>
    <div class="admin-row">
      <div class="who">${escapeHtml(FORWARD.address)}</div>
      <div class="meta">${a.connected ? `Connected ${days === 0 ? "today" : `${days} day${days === 1 ? "" : "s"} ago`}. In Google's Testing mode this lasts about 7 days; reconnect if checks start failing.` : "Not connected yet. Sign in as the inbox account."}</div>
      <button class="btn ${a.connected ? "ghost" : "primary"} small" onclick="window.open('/auth/inbox', 'inbox-sign-in', 'width=520,height=700')">${a.connected ? "Reconnect inbox" : "Connect inbox"}</button>
    </div>
    ${remindersAdminCard(a)}`;
}

// The next-day "How was the ...?" emails go out from the receipts inbox once a day (vercel.json crons)
function remindersAdminCard(a) {
  const r = typeof ADMIN !== "undefined" ? ADMIN.reminders : null;
  const result = !r ? "" : r.busy ? "Working..." : r.ok
    ? (r.sent || r.failed ? `Sent ${r.sent}${r.failed ? `, ${r.failed} failed (see the logs)` : ""}.` : `${r.due} meal${r.due === 1 ? "" : "s"} due right now.`)
    : escapeHtml(r.reason || r.error || "Didn't run.");
  return `
    <h3 class="section-label">Next-day reminder emails</h3>
    <div class="admin-row">
      <div class="who">"How was the ...?" with one-tap ratings</div>
      <div class="meta">${!a.connected ? "Connect the inbox first. The emails are sent from it." : a.canSend ? "Sent once a day (late afternoon) to people who cooked 14 to 48 hours ago and haven't rated the meal." : "Reconnect the inbox once so it's allowed to send email."}${result ? `<br><b>${result}</b>` : ""}</div>
      ${a.connected && a.canSend ? `<div style="display:flex;gap:8px;flex-wrap:wrap"><button class="btn ghost small" onclick="sendRemindersNow(true)">Check who's due</button><button class="btn primary small" onclick="sendRemindersNow(false)">Send now</button></div>` : ""}
    </div>`;
}
