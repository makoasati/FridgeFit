/*
 * FridgeFit: accounts and saved data
 * ------------------------------------
 *   1. Start-up: who is signed in, load their saved data, pick the first screen
 *   2. Sign-in: Google, or an emailed link / 6-digit code
 *   3. Saving: after every render, save whatever changed (profile, groceries, saved recipes)
 *   4. Account: the account screen: today's AI use, sign out, delete account
 *
 * Loaded after app.js and scan.js; uses their state, screens, render(), go(), toast() and log().
 */

/* =========================== 1. START-UP =========================== */

const ACCOUNT = {
  hydrated: false,         // saved data loaded, so saving is allowed
  saved: {},               // last snapshot sent to the server, per part
  timer: null,
  failing: false,
  usage: null,             // { today, limit }
  signIn: { email: "", sent: false, busy: false, error: "" },
  confirmDelete: false,
};

async function bootAccount() {
  const s = await loadBackendStatus();
  if (!s) {                                  // opened as a plain file: the old simulated demo
    go("welcome");
    return;
  }
  // The on-screen log is for testing: shown on a laptop, hidden on the live app unless ?debug=1
  if (s.accounts !== "local" && !/[?&]debug=1/.test(location.search)) document.body.classList.add("no-log");
  log("AI", s.mode === "real" ? `Real AI is on (${s.model})` : `Simulated AI (${s.reason})`);
  if (!s.signedIn) {
    go("signIn");
    return;
  }
  await loadSavedData();
}

/* Today's date and time zone, so the server can tell when "yesterday's meal" is due for a follow-up */
const dayQuery = () => `today=${encodeURIComponent(localDate())}&tz=${new Date().getTimezoneOffset()}`;

/* What the person's own meals say: progress numbers, what they liked, and a follow-up that's due */
function applyHistory(h) {
  if (!h) return;
  state.history = h;
  state.liked = h.liked;
  state.disliked = h.disliked;
  state.learned = h.learned || {};
  state.recentRatings = h.recentRatings;
  state.recentlyCooked = h.recentlyCooked || [];
  state.pendingFollowUp = h.pendingFollowUp;
}

async function loadSavedData() {
  let me;
  try {
    const res = await apiFetch(`/api/me?${dayQuery()}`);
    if (res.status === 401) return;          // onSignedOut already moved to sign-in
    me = await res.json();
    if (!res.ok) throw new Error(me.error || `HTTP ${res.status}`);
  } catch (error) {
    state.loadError = error.message;
    go("loadError");
    return;
  }
  const p = me.profile;
  if (p) {
    state.prefs = { ...state.prefs, ...(p.prefs || {}), custom: { cuisines: [], allergies: [], ...((p.prefs || {}).custom || {}) } };
    // Budgets saved before the dash change ("$50–$100 / week") still match the quiz option
    if (state.prefs.budget) state.prefs.budget = state.prefs.budget.replace("–", "-");
    state.tasteAnswers = p.tasteAnswers || {};
    state.setupDone = !!p.setupDone;
  }
  state.inventory = (me.inventory || []).map((item) => (typeof refreshFreshness === "function" ? refreshFreshness(item) : item));
  state.saved = me.marks.saved || [];
  state.shopping = me.shopping || [];
  state.reminders = me.reminders !== false;
  state.rejected = (me.marks.rejected || []).map((r) => r.recipeId);
  state.rejectedReasons = Object.fromEntries((me.marks.rejected || []).map((r) => [r.recipeId, r.reason]));
  ACCOUNT.usage = me.usage;
  applyHistory(me.history);
  if (typeof refreshGmailStatus === "function") refreshGmailStatus();   // Gmail beta status for this person
  if (typeof refreshForwardStatus === "function") { refreshForwardStatus(); refreshOutlookStatus(); }
  ACCOUNT.saved = snapshots();               // what's on the server now; nothing to save yet
  ACCOUNT.hydrated = true;
  log("Setup", p && p.setupDone
    ? `Signed in as ${me.user.email}. Loaded ${state.inventory.length} grocery item(s), ${state.saved.length} saved recipe(s).`
    : `Signed in as ${me.user.email}. No setup yet.`);
  if (state.setupDone) {
    await loadRecipesById(state.saved);        // saved recipes come from the catalog; fetch them for the Saved list
    showTonight("Home opened");
    go("home");
  } else {
    go("welcome");
  }
}

/* A request came back 401: the session ended (signed out elsewhere, or expired) */
function onSignedOut() {
  if (state.screen === "signIn") return;
  ACCOUNT.hydrated = false;
  BACKEND.signedIn = false;
  toast("Please sign in again.");
  go("signIn");
}

screens.loadError = () => `
  <div class="welcome">
    <div class="icon-hero">${icon("wifiOff")}</div>
    <h2>We couldn't load your kitchen</h2>
    <p class="muted center">${escapeHtml(state.loadError || "Check your connection.")}</p>
    <button class="btn primary block" onclick="go('loading'); loadSavedData()">Try again</button>
  </div>`;

/* =========================== 2. SIGN-IN =========================== */

screens.signIn = () => {
  const si = ACCOUNT.signIn;
  if (BACKEND.accounts === "not-set-up") {
    return `
      <div class="welcome">
        <div class="welcome-hero"></div>
        <h1>FridgeFit</h1>
        <div class="notice">Sign-in isn't switched on for this server yet, so nothing can be saved. Check back soon.</div>
      </div>`;
  }
  const emailStep = !si.sent ? `
      <label class="field-label" for="signInEmail">Email</label>
      <input id="signInEmail" type="email" autocomplete="email" inputmode="email" placeholder="you@example.com"
        value="${escapeHtml(si.email)}" onkeydown="if (event.key === 'Enter') sendSignInEmail()">
      <button class="btn primary block" onclick="sendSignInEmail()" ${si.busy ? "disabled" : ""}>${si.busy ? "Sending..." : "Email me a sign-in link"}</button>`
    : `
      <div class="notice">We sent an email to <b>${escapeHtml(si.email)}</b>. Tap the link in it, or type the code from it here.</div>
      <label class="field-label" for="signInCode">Code from the email</label>
      <input id="signInCode" inputmode="numeric" autocomplete="one-time-code" placeholder="123456" maxlength="10"
        onkeydown="if (event.key === 'Enter') verifySignInCode()">
      <button class="btn primary block" onclick="verifySignInCode()" ${si.busy ? "disabled" : ""}>${si.busy ? "Checking..." : "Sign in"}</button>
      <button class="btn ghost block" onclick="ACCOUNT.signIn = { email: ACCOUNT.signIn.email, sent: false, busy: false, error: '' }; render()">Use a different email</button>`;
  return `
    <div class="welcome sign-in">
      <div class="welcome-hero"></div>
      <h1>Cook what you have, before it goes bad.</h1>
      <p class="lead">Recipe suggestions built from your groceries, ranked by what needs using first. Sign in so your groceries, tastes and meals are saved.</p>
      <div class="demo-card">
        <b>Just looking?</b>
        <span>Try the full app with no sign-in. A sample receipt and fridge photo are included.</span>
        <button class="btn primary block" onclick="startDemo()" ${ACCOUNT.demoBusy ? "disabled" : ""}>${ACCOUNT.demoBusy ? "Starting the demo..." : "Try the demo"}</button>
      </div>
      <a class="btn google block" href="/auth/signin/google">
        <svg width="18" height="18" viewBox="0 0 48 48" aria-hidden="true"><path fill="#EA4335" d="M24 9.5c3.5 0 6.6 1.2 9.1 3.6l6.8-6.8C35.8 2.4 30.3 0 24 0 14.6 0 6.6 5.4 2.7 13.3l7.9 6.1C12.5 13.6 17.8 9.5 24 9.5z"/><path fill="#4285F4" d="M46.1 24.5c0-1.6-.1-3.1-.4-4.5H24v9h12.4c-.5 2.9-2.2 5.3-4.6 6.9l7.4 5.7c4.3-4 6.9-9.9 6.9-17.1z"/><path fill="#FBBC05" d="M10.6 28.6c-.5-1.4-.8-3-.8-4.6s.3-3.2.8-4.6l-7.9-6.1C1 16.6 0 20.2 0 24s1 7.4 2.7 10.7l7.9-6.1z"/><path fill="#34A853" d="M24 48c6.5 0 11.9-2.1 15.9-5.8l-7.4-5.7c-2.1 1.4-4.8 2.2-8.5 2.2-6.2 0-11.5-4.1-13.4-9.9l-7.9 6.1C6.6 42.6 14.6 48 24 48z"/></svg>
        Continue with Google
      </a>
      ${(BACKEND.providers || []).includes("azure") ? `<a class="btn google block" href="/auth/signin/microsoft">
        <svg width="18" height="18" viewBox="0 0 23 23" aria-hidden="true"><path fill="#F35325" d="M1 1h10v10H1z"/><path fill="#81BC06" d="M12 1h10v10H12z"/><path fill="#05A6F0" d="M1 12h10v10H1z"/><path fill="#FFBA08" d="M12 12h10v10H12z"/></svg>
        Continue with Microsoft
      </a>` : ""}
      <div class="or-divider"><span>or</span></div>
      ${emailStep}
      ${si.error ? `<p class="error-text">${escapeHtml(si.error)}</p>` : ""}
      ${BACKEND.devLogin ? `<a class="btn ghost block" href="/auth/dev-login?email=tester@fridgefit.local">Dev login (testing only)</a>` : ""}
      <p class="small-text muted center legal-links">By continuing you agree to the <a href="/terms.html">Terms</a> and <a href="/privacy.html">Privacy policy</a>.</p>
    </div>`;
};

async function startDemo() {
  ACCOUNT.demoBusy = true;
  ACCOUNT.signIn.error = "";
  render();
  try {
    const res = await fetch("/auth/demo", { method: "POST", credentials: "same-origin" });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || "Couldn't start the demo. Please try again.");
    location.reload();
  } catch (error) {
    ACCOUNT.demoBusy = false;
    ACCOUNT.signIn.error = error.message;
    render();
  }
}

async function sendSignInEmail() {
  const input = document.getElementById("signInEmail");
  const email = (input ? input.value : "").trim();
  Object.assign(ACCOUNT.signIn, { email, error: "" });
  if (!/^\S+@\S+\.\S+$/.test(email)) { ACCOUNT.signIn.error = "Type your email address."; return render(); }
  ACCOUNT.signIn.busy = true;
  render();
  try {
    const res = await fetch("/auth/email", { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email }) });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    ACCOUNT.signIn.sent = true;
  } catch (error) {
    ACCOUNT.signIn.error = error.message;
  }
  ACCOUNT.signIn.busy = false;
  render();
  const code = document.getElementById("signInCode");
  if (code) code.focus();
}

async function verifySignInCode() {
  const input = document.getElementById("signInCode");
  const code = (input ? input.value : "").replace(/\s+/g, "");
  if (!/^\d{6,10}$/.test(code)) { ACCOUNT.signIn.error = "Type the code from the email (digits only)."; return render(); }
  Object.assign(ACCOUNT.signIn, { busy: true, error: "" });
  render();
  try {
    const res = await fetch("/auth/email/verify", { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email: ACCOUNT.signIn.email, code }) });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    ACCOUNT.signIn = { email: "", sent: false, busy: false, error: "" };
    go("loading");
    await bootAccount();
  } catch (error) {
    Object.assign(ACCOUNT.signIn, { busy: false, error: error.message });
    render();
  }
}

/* =========================== 3. SAVING =========================== */
/* After every render, compare what's on screen with what was last saved, and send only the parts
   that changed, a moment later (so a burst of taps is one save). */

/* What the database records for an item, from the status the app already tracks: cooked with → used,
   went bad → spoiled, "don't have it" → removed. These are the outcomes the freshness estimates learn from. */
const STOCK_FOR = { used: "used", spoiled: "spoiled", missing: "removed" };

function snapshots() {
  return {
    profile: JSON.stringify({ prefs: state.prefs, tasteAnswers: state.tasteAnswers, setupDone: !!state.setupDone }),
    inventory: JSON.stringify(state.inventory.map((i) => ({ ...i, stock: STOCK_FOR[i.status] || "have" }))),
    shopping: JSON.stringify(state.shopping || []),
    marks: JSON.stringify({ saved: state.saved, rejected: state.rejected.map((id) => ({ recipeId: id, reason: (state.rejectedReasons || {})[id] || null })) }),
  };
}

function afterRender() {
  if (!ACCOUNT.hydrated) return;
  clearTimeout(ACCOUNT.timer);
  ACCOUNT.timer = setTimeout(saveChanges, 700);
}

const SAVE_ROUTES = { profile: "/api/profile", inventory: "/api/inventory", marks: "/api/marks", shopping: "/api/shopping" };

async function saveChanges({ keepalive = false } = {}) {
  if (!ACCOUNT.hydrated) return;
  const now = snapshots();
  for (const part of Object.keys(SAVE_ROUTES)) {
    if (now[part] === ACCOUNT.saved[part]) continue;
    const body = part === "inventory" || part === "shopping" ? JSON.stringify({ items: JSON.parse(now[part]) }) : now[part];
    try {
      const res = await apiFetch(SAVE_ROUTES[part], { method: "PUT", headers: { "Content-Type": "application/json" }, body, keepalive });
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || `HTTP ${res.status}`);
      ACCOUNT.saved[part] = now[part];
      if (ACCOUNT.failing) { ACCOUNT.failing = false; toast("Saved."); }
    } catch (error) {
      if (!ACCOUNT.failing) toast("Couldn't save your changes. We'll keep trying.");
      ACCOUNT.failing = true;
      clearTimeout(ACCOUNT.timer);
      ACCOUNT.timer = setTimeout(saveChanges, 5000);   // try again; the next render also retries
      return;
    }
  }
}

// Leaving or hiding the tab: send anything not saved yet
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") saveChanges({ keepalive: true }); });

/* =========================== 4. ACCOUNT =========================== */

function accountButton() {
  if (!BACKEND.signedIn || ["signIn", "loading", "account", "loadError", "admin"].includes(state.screen)) return `<span class="appbar-note"></span>`;
  if (BACKEND.user && BACKEND.user.local) return `<span class="appbar-note"></span>`;
  return `<button class="account-btn" onclick="openAccount()" aria-label="Your account">${icon("user")}</button>`;
}

async function openAccount() {
  ACCOUNT.confirmDelete = false;
  state.accountBack = state.screen;
  go("account");
  try {
    const res = await apiFetch("/api/me");
    if (res.ok) { ACCOUNT.usage = (await res.json()).usage; if (state.screen === "account") render(); }
  } catch {}
}

screens.account = () => {
  const u = ACCOUNT.usage;
  const demo = !!(BACKEND.user && BACKEND.user.demo);
  const email = demo ? "Demo visitor" : BACKEND.user ? BACKEND.user.email : "";
  return `
    <h2>Account</h2>
    <div class="card account-card">
      <div class="row-between"><span class="muted">Signed in as</span><b>${escapeHtml(email)}</b></div>
      ${demo ? `<p class="small-text muted">This is a demo account. Sign out and tap Try the demo again to start over from the beginning.</p>` : ""}
      ${u ? `<div class="row-between"><span class="muted">AI requests today</span><b>${Math.min(u.today, u.limit)} of ${u.limit}</b></div>` : ""}
      ${!demo && BACKEND.user ? `<div class="row-between"><span class="muted">"How was it?" email the day after you cook</span>
        <div class="seg" role="group" aria-label="Reminder emails">
          <button class="${state.reminders !== false ? "on" : ""}" aria-pressed="${state.reminders !== false}" onclick="setReminders(true)">On</button>
          <button class="${state.reminders === false ? "on" : ""}" aria-pressed="${state.reminders === false}" onclick="setReminders(false)">Off</button>
        </div></div>` : ""}
    </div>
    <div class="menu-list">
      <button class="menu-item" onclick="go('quizPrefs')">${icon("utensils")}<span>Tastes and allergies</span><span class="chev">${icon("chev")}</span></button>
      <button class="menu-item" onclick="go('addGroceries')">${icon("receipt")}<span>Add groceries</span><span class="chev">${icon("chev")}</span></button>
      ${state.history && state.history.progress.mealsCooked ? `<button class="menu-item" onclick="openProgress()">${icon("trend")}<span>Your progress</span><span class="chev">${icon("chev")}</span></button>` : ""}
      ${BACKEND.user && BACKEND.user.admin ? `<button class="menu-item" onclick="openAdmin()">${icon("tools")}<span>Admin: Gmail beta, inbox, metrics</span><span class="chev">${icon("chev")}</span></button>` : ""}
      <button class="menu-item" onclick="openHelp('account')">${icon("book")}<span>How FridgeFit works</span><span class="chev">${icon("chev")}</span></button>
      <button class="menu-item" onclick="signOut()">${icon("signOut")}<span>Sign out</span></button>
    </div>
    ${state.setupDone ? "" : `<button class="btn ghost block" onclick="go(state.accountBack || 'home')">Back</button>`}

    <h3 class="section-label">Delete your account</h3>
    <p class="small-text muted">Deletes your groceries, taste preferences, cookbook, meals and history, and disconnects Gmail. This can't be undone.</p>
    ${ACCOUNT.confirmDelete ? `
      <label class="field-label" for="deleteConfirm">Type <b>delete</b> to confirm</label>
      <input id="deleteConfirm" autocomplete="off" placeholder="delete">
      <div class="row">
        <button class="btn danger small" onclick="deleteAccount()">Delete everything</button>
        <button class="btn ghost small" onclick="ACCOUNT.confirmDelete = false; render()">Cancel</button>
      </div>`
    : `<button class="btn danger-ghost block" onclick="ACCOUNT.confirmDelete = true; render()">Delete my account</button>`}
    <p class="small-text muted center legal-links"><a href="/privacy.html">Privacy policy</a> · <a href="/terms.html">Terms</a></p>`;
};

async function signOut() {
  await saveChanges();
  await fetch("/auth/logout", { method: "POST", credentials: "same-origin" }).catch(() => {});
  location.reload();
}

async function deleteAccount() {
  const typed = (document.getElementById("deleteConfirm") || {}).value || "";
  if (typed.trim().toLowerCase() !== "delete") return toast('Type "delete" to confirm.');
  ACCOUNT.hydrated = false;                 // stop saving
  try {
    const res = await apiFetch("/api/account", { method: "DELETE" });
    if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || `HTTP ${res.status}`);
    location.reload();
  } catch (error) {
    ACCOUNT.hydrated = true;
    toast(`Couldn't delete the account: ${error.message}`);
  }
}

bootAccount();

/* Progress from the account screen, from the person's own history */
async function openProgress() {
  try {
    const res = await apiFetch(`/api/history?${dayQuery()}`);
    if (res.ok) applyHistory(await res.json());
  } catch {}
  const p = (state.history || {}).progress;
  if (!p) return toast("Cook a meal first to see your progress.");
  state.progress = {
    itemsUsedBeforeBad: p.itemsUsedBeforeBad,
    mealsCookedAtHome: p.mealsCooked,
    itemsThrownOut: p.itemsThrownOut,
    averageRating: p.averageRating == null ? "Not rated yet" : `${p.averageRating.toFixed(1)} / 5`,
  };
  go("progress");
}

/* Installable on phones ("Add to Home Screen"). Only over http(s), and never on the laptop's plain file. */
if ("serviceWorker" in navigator && location.protocol.startsWith("http")) {
  window.addEventListener("load", () => navigator.serviceWorker.register("/sw.js").catch(() => {}));
}

/* ======================= ADMIN: Gmail beta requests ======================= */
/* Only for ADMIN_EMAILS. Google has no API for adding OAuth test users, so approving is two steps:
   copy the waiting addresses into Google Cloud (Google Auth Platform → Audience → Test users),
   then tap Approved here. Approved people see "Connect Gmail" the next time they open the app. */

const ADMIN = { list: null, error: "", busy: false };

// The next-day "How was the ...?" email (lib/reminders.js). On unless the person turns it off.
async function setReminders(on) {
  const before = state.reminders;
  state.reminders = on;
  render();
  try {
    const res = await apiFetch("/api/profile", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ reminders: on }) });
    if (!res.ok) throw new Error();
    toast(on ? "Reminder emails on" : "Reminder emails off");
  } catch {
    state.reminders = before;
    render();
    toast("Couldn't save that. Try again.");
  }
}

// Admin: send today's reminder emails now instead of waiting for the daily run
async function sendRemindersNow(dry) {
  ADMIN.reminders = { busy: true };
  render();
  try {
    const res = await apiFetch(`/api/admin/reminders${dry ? "?dry=1" : ""}`, { method: "POST" });
    ADMIN.reminders = await res.json();
  } catch {
    ADMIN.reminders = { ok: false, reason: "Couldn't reach the server." };
  }
  if (state.screen === "admin") render();
}

async function openAdmin() {
  state.accountBack = "account";
  go("admin");
  if (typeof refreshForwardStatus === "function") refreshForwardStatus();
  await loadAdmin();
}

async function loadMetrics() {
  try {
    const res = await apiFetch("/api/admin/metrics");
    if (res.ok) { ADMIN.metrics = await res.json(); if (state.screen === "admin") render(); }
  } catch {}
}

function metricsCard() {
  const m = ADMIN.metrics;
  if (!m) return "";
  const show = (v, target) => (v === null ? "<span class='muted'>no data yet</span>" : `<b>${v}%</b>${target ? ` <span class="muted">(target ${target}%)</span>` : ""}`);
  return `
    <h3 class="section-label">Is the AI learning? (last ${m.days} days)</h3>
    <div class="card account-card">
      <div class="row-between"><span class="muted">People active</span><b>${m.people}</b></div>
      <div class="row-between"><span class="muted">Suggestion sets</span><b>${m.suggestionSets}</b></div>
      <div class="row-between"><span class="muted">Meals cooked (from suggestions)</span><b>${m.mealsCooked} (${m.mealsFromSuggestions})</b></div>
      <div class="row-between"><span class="muted">Cook rate</span>${show(m.cookRate, 60)}</div>
      <div class="row-between"><span class="muted">Precision@3 (cooked within 2 days)</span>${show(m.precisionAt3)}</div>
      <div class="row-between"><span class="muted">Freshness within 2 days</span>${show(m.freshnessWithin2Days, 80)}</div>
      <div class="row-between"><span class="muted">Sets with a new-to-you recipe</span>${show(m.newRecipeShare, 20)}</div>
    </div>`;
}

async function loadAdmin() {
  loadMetrics();
  try {
    const res = await apiFetch("/api/admin/gmail");
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    Object.assign(ADMIN, { list: data, error: "" });
  } catch (error) {
    ADMIN.error = error.message;
  }
  if (state.screen === "admin") render();
}

async function decideRequest(userId, status) {
  ADMIN.busy = true;
  render();
  try {
    const res = await apiFetch("/api/admin/gmail", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ userId, status }) });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  } catch (error) {
    toast(error.message);
  }
  ADMIN.busy = false;
  await loadAdmin();
}

function copyWaiting() {
  const box = document.getElementById("waitingEmails");
  if (!box || !box.value) return;
  box.select();
  (navigator.clipboard ? navigator.clipboard.writeText(box.value) : Promise.reject()).then(() => toast("Copied. Paste them into Google Cloud's Test users."), () => { document.execCommand("copy"); toast("Copied."); });
}

screens.admin = () => {
  const L = ADMIN.list;
  if (ADMIN.error) return `<h2>Gmail beta</h2><div class="notice warn">${escapeHtml(ADMIN.error)}</div><button class="btn ghost block" onclick="go('account')">Back</button>`;
  if (!L) return `<h2>Gmail beta</h2><div class="loading-card"><div class="spinner"></div><span>Loading requests...</span></div>`;
  const waiting = L.requests.filter((r) => r.status === "requested");
  const when = (iso) => (iso ? new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric" }) : "");
  const row = (r) => `
    <div class="admin-row">
      <div class="who">${escapeHtml(r.gmailAddress)}</div>
      <div class="meta">Signs in as ${escapeHtml(r.signinEmail || "?")} · asked ${when(r.requestedAt)}${r.decidedAt ? ` · decided ${when(r.decidedAt)}` : ""}</div>
      <div class="row-between"><span class="status ${r.status}">${r.status}</span>
        <span class="row">
          ${r.status !== "approved" ? `<button class="btn primary small" onclick="decideRequest('${r.userId}', 'approved')" ${ADMIN.busy ? "disabled" : ""}>Approved</button>` : ""}
          ${r.status !== "declined" ? `<button class="btn ghost small" onclick="decideRequest('${r.userId}', 'declined')" ${ADMIN.busy ? "disabled" : ""}>${r.status === "approved" ? "Remove" : "Decline"}</button>` : ""}
        </span></div>
    </div>`;
  return `
    <h2>Gmail beta</h2>
    <p class="muted">${L.approvedCount} of ${L.cap} tester spots used (Google's limit).</p>
    ${waiting.length ? `
      <h3 class="section-label">Waiting (${waiting.length})</h3>
      <p class="small-text muted">1. Copy these and add them in Google Cloud → Google Auth Platform → Audience → Test users. 2. Tap <b>Approved</b> on each.</p>
      <textarea id="waitingEmails" class="copy-box" readonly>${escapeHtml(waiting.map((r) => r.gmailAddress).join(", "))}</textarea>
      <button class="btn ghost block" onclick="copyWaiting()">${icon("copy")}Copy all waiting addresses</button>
      ${waiting.map(row).join("")}` : `<div class="notice">No one is waiting.</div>`}
    ${L.requests.some((r) => r.status !== "requested") ? `<h3 class="section-label">Decided</h3>${L.requests.filter((r) => r.status !== "requested").map(row).join("")}` : ""}
    <p class="small-text muted">Removing someone here hides Gmail in their app. Also remove them from Google Cloud's test users to free the spot.</p>
    ${typeof inboxAdminCard === "function" ? inboxAdminCard() : ""}
    ${metricsCard()}
    <button class="btn ghost block" onclick="go('account')">Back</button>`;
};
