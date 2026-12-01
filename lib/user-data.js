// Everything a signed-in person's data goes through: profile, groceries, saved/rejected recipes,
// the event log, the daily AI limit, and deleting the account. Takes a store from lib/store.js.

import { learnProfile } from "./learn.js";
import { pickDue } from "./reminders.js";

const STOCK = new Set(["have", "used", "spoiled", "removed"]);
const clip = (v, n) => (v == null ? null : String(v).slice(0, n));
const intOrNull = (v) => (Number.isFinite(Number(v)) && v !== null && v !== "" ? Math.round(Number(v)) : null);
const dateOrNull = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v || "")) ? String(v) : null);

// Food that was frozen, and pantry items with no expiry, say nothing about how long fresh food keeps in the fridge
const countsForShelfLife = (row) => !(row.data && (row.data.frozen || row.data.everFrozen || row.data.pantryItem));

/* -------------------------- groceries: app item <-> row -------------------------- */

// Display-only fields live in `data`; the fields the server reasons about get their own columns.
const COLUMN_FIELDS = new Set(["id", "name", "canonical", "qty", "category", "purchasedOn", "minDays", "maxDays", "highRisk", "stock", "source"]);

export function itemToRow(item, userId) {
  const data = {};
  for (const [k, v] of Object.entries(item || {})) if (!COLUMN_FIELDS.has(k)) data[k] = v;
  return {
    user_id: userId,
    id: clip(item.id, 120),
    name: clip(item.name, 200) || "Unnamed item",
    canonical: clip(item.canonical, 120),
    qty: clip(item.qty, 60),
    category: clip(item.category, 40),
    purchased_on: dateOrNull(item.purchasedOn),
    min_days: intOrNull(item.minDays),
    max_days: intOrNull(item.maxDays),
    high_risk: !!item.highRisk,
    status: STOCK.has(item.stock) ? item.stock : "have",
    source: clip(item.source, 40),
    data,
  };
}

export function rowToItem(row) {
  return {
    ...(row.data || {}),
    id: row.id,
    name: row.name,
    canonical: row.canonical,
    qty: row.qty,
    category: row.category,
    purchasedOn: row.purchased_on,
    minDays: row.min_days,
    maxDays: row.max_days,
    highRisk: row.high_risk,
    stock: row.status,
    source: row.source,
  };
}

/* ------------------------------- reads ------------------------------- */

export async function loadMe(store, user, { limit }) {
  const [profiles, items, marks, usage] = await Promise.all([
    store.select("profiles", { user_id: user.id }),
    store.select("inventory_items", { user_id: user.id, status: "have" }, { order: "created_at" }),
    store.select("recipe_marks", { user_id: user.id }, { order: "created_at" }),
    store.select("ai_usage", { user_id: user.id, day: today() }),
  ]);
  const p = profiles[0];
  return {
    user: { email: user.email },
    profile: p ? { prefs: p.prefs || {}, tasteAnswers: p.taste_answers || {}, setupDone: !!p.setup_done } : null,
    shopping: p && Array.isArray(p.shopping) ? p.shopping : [],
    reminders: p ? p.reminders !== false : true,
    inventory: items.map(rowToItem),
    marks: {
      saved: marks.filter((m) => m.mark === "saved").map((m) => m.recipe_id),
      rejected: marks.filter((m) => m.mark === "rejected").map((m) => ({ recipeId: m.recipe_id, reason: m.reason })),
    },
    usage: { today: usage[0] ? usage[0].count : 0, limit },
  };
}

/* ------------------------------- writes ------------------------------- */

export async function saveProfile(store, user, body) {
  const row = { user_id: user.id, email: user.email };
  if (body.prefs && typeof body.prefs === "object") row.prefs = body.prefs;
  if (body.tasteAnswers && typeof body.tasteAnswers === "object") row.taste_answers = body.tasteAnswers;
  if (typeof body.setupDone === "boolean") row.setup_done = body.setupDone;
  if (typeof body.reminders === "boolean") row.reminders = body.reminders;
  if (JSON.stringify(row).length > 50_000) throw Object.assign(new Error("Profile is too large."), { status: 413 });
  await store.upsert("profiles", [row], "user_id");
  return { ok: true };
}

// The shopping list, replaced whole each time (the app sends all of it). Things to buy, from recipes or typed in.
export async function saveShopping(store, user, body) {
  const items = (Array.isArray(body.items) ? body.items : []).filter((i) => i && i.id && i.name).slice(0, 300).map((i) => ({
    id: clip(i.id, 80),
    name: clip(i.name, 120),
    qty: clip(i.qty, 60) || "",
    aisle: clip(i.aisle, 30) || "Other",
    // How much to buy, in base units (g, ml or a count); shown in US or metric by the app
    amount: i.amount && Number.isFinite(Number(i.amount.v)) && ["g", "ml", "count"].includes(i.amount.u) ? { v: Number(i.amount.v), u: i.amount.u } : null,
    for: (Array.isArray(i.for) ? i.for : []).slice(0, 10).map((r) => ({ recipeId: clip(r && r.recipeId, 120), name: clip(r && r.name, 200) })),
    checked: !!i.checked,
    addedAt: clip(i.addedAt, 40),
  }));
  await store.upsert("profiles", [{ user_id: user.id, email: user.email, shopping: items }], "user_id");
  return { ok: true, saved: items.length };
}

// The app sends its whole current grocery list. Anything it sent is saved; anything that was
// "have" before and isn't in the list any more is marked removed (used/spoiled rows are left alone).
export async function syncInventory(store, user, body) {
  const items = Array.isArray(body.items) ? body.items.filter((i) => i && i.id && i.name) : [];
  if (items.length > 500) throw Object.assign(new Error("Too many items."), { status: 413 });
  const rows = items.map((i) => itemToRow(i, user.id));
  const before = rows.length ? await store.select("inventory_items", { user_id: user.id }, { columns: "id,status" }) : [];
  const was = new Map(before.map((r) => [r.id, r.status]));
  if (rows.length) await store.upsert("inventory_items", rows, "user_id,id");
  // Note when an item was used up or went bad: with the purchase date, that's how long it really lasted
  const now = new Date().toISOString();
  for (const r of rows) {
    if ((r.status === "used" || r.status === "spoiled") && was.get(r.id) !== r.status) {
      await store.update("inventory_items", { user_id: user.id, id: r.id }, { ended_at: now });
    }
  }
  const keep = new Set(rows.map((r) => r.id));
  const current = await store.select("inventory_items", { user_id: user.id, status: "have" }, { columns: "id" });
  const gone = current.filter((r) => !keep.has(r.id));
  for (const r of gone) await store.update("inventory_items", { user_id: user.id, id: r.id }, { status: "removed" });
  return { ok: true, saved: rows.length, removed: gone.length };
}

export async function syncMarks(store, user, body) {
  const saved = (Array.isArray(body.saved) ? body.saved : []).map((id) => clip(id, 120)).filter(Boolean);
  const rejected = (Array.isArray(body.rejected) ? body.rejected : [])
    .map((r) => (typeof r === "string" ? { recipeId: r } : r))
    .filter((r) => r && r.recipeId)
    .map((r) => ({ recipeId: clip(r.recipeId, 120), reason: clip(r.reason, 200) }));
  const want = [
    ...saved.map((id) => ({ user_id: user.id, recipe_id: id, mark: "saved", reason: null })),
    ...rejected.map((r) => ({ user_id: user.id, recipe_id: r.recipeId, mark: "rejected", reason: r.reason })),
  ];
  if (want.length > 2000) throw Object.assign(new Error("Too many saved or rejected recipes."), { status: 413 });
  const have = await store.select("recipe_marks", { user_id: user.id });
  const key = (m) => `${m.recipe_id}|${m.mark}`;
  const wanted = new Set(want.map(key));
  for (const m of have) if (!wanted.has(key(m))) await store.remove("recipe_marks", { user_id: user.id, recipe_id: m.recipe_id, mark: m.mark });
  if (want.length) await store.upsert("recipe_marks", want, "user_id,recipe_id,mark");
  return { ok: true };
}

export async function logEvent(store, user, { type, message, data }) {
  await store.insert("events", [{ user_id: user ? user.id : null, type: clip(type, 40) || "event", message: clip(message, 4000), data: data ?? null }]);
}

/* ------------------------------ meals and learning ------------------------------ */

const mealRow = (body) => ({
  recipe_id: clip(body.recipeId, 120),
  recipe_name: clip(body.recipeName, 200),
  swaps: Array.isArray(body.swaps) ? body.swaps.slice(0, 30).map((s) => clip(s, 200)) : [],
  used_items: Array.isArray(body.usedItems)
    ? body.usedItems.slice(0, 50).map((i) => ({ id: clip(i.id, 120), name: clip(i.name, 120), emoji: clip(i.emoji, 8), urgency: clip(i.urgency, 10) }))
    : [],
  went_bad: Array.isArray(body.wentBad) ? body.wentBad.slice(0, 30).map((s) => clip(s, 120)) : [],
  source: clip(body.source, 20) || null,
  rec_id: clip(body.recId, 60) || null,
});

export async function addMeal(store, user, body) {
  if (!body.recipeId) throw Object.assign(new Error("Which recipe was cooked?"), { status: 400 });
  const [row] = await store.insert("meals", [{ user_id: user.id, ...mealRow(body) }]);
  return { ok: true, id: row.id };
}

// Wrap-up notes, then the next-day follow-up (rating and what happened to the food)
export async function updateMeal(store, user, mealId, body) {
  const patch = {};
  if (typeof body.notes === "string") patch.notes = clip(body.notes, 2000);
  if (Number.isInteger(body.rating) && body.rating >= 1 && body.rating <= 5) patch.rating = body.rating;
  if (body.followUp && typeof body.followUp === "object") {
    patch.follow_up = body.followUp;
    patch.follow_up_done = true;
  }
  if (body.skipFollowUp === true) patch.follow_up_done = true;
  if (JSON.stringify(patch).length > 20_000) throw Object.assign(new Error("Too much feedback in one go."), { status: 413 });
  const rows = await store.update("meals", { user_id: user.id, id: mealId }, patch);
  if (!rows.length) throw Object.assign(new Error("That meal wasn't found."), { status: 404 });
  return { ok: true };
}

// Progress numbers, what the ranking should learn, and a follow-up to ask, all from the person's own meals.
// `catalog` (optional) lets liked cuisines be worked out from the recipes they rated well.
export async function history(store, user, { today: todayLocal, tzOffset = 0, catalog } = {}) {
  const cols = { columns: "id,name,canonical,purchased_on,ended_at,status,data" };
  const [meals, used, spoiled, marks] = await Promise.all([
    store.select("meals", { user_id: user.id }, { order: "cooked_at", desc: true, limit: 200 }),
    store.select("inventory_items", { user_id: user.id, status: "used" }, cols),
    store.select("inventory_items", { user_id: user.id, status: "spoiled" }, cols),
    store.select("recipe_marks", { user_id: user.id, mark: "rejected" }, { order: "created_at", desc: true, limit: 300 }),
  ]);
  const finished = [...used, ...spoiled].filter(countsForShelfLife);
  const learned = learnProfile({
    meals, marks, catalog: catalog || [],
    items: finished.map((r) => ({ name: r.name, canonical: r.canonical, purchased_on: r.purchased_on, ended_at: r.ended_at, status: r.status })),
  });
  const rated = meals.filter((m) => Number.isInteger(m.rating));
  const byId = new Map((catalog || []).map((r) => [r.id, r]));
  const avg = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;
  // Ask about the most recent meal that hasn't been followed up, once it's no longer the day it was cooked.
  // Days are the person's local days: tzOffset is the browser's getTimezoneOffset() (minutes, 360 in Chicago).
  const day = (iso) => {
    const t = Date.parse(iso);
    return Number.isFinite(t) ? new Date(t - (Number(tzOffset) || 0) * 60000).toISOString().slice(0, 10) : "";
  };
  const pending = meals.find((m) => !m.follow_up_done && (!todayLocal || day(m.cooked_at) < todayLocal));
  return {
    progress: {
      mealsCooked: meals.length,
      itemsUsedBeforeBad: meals.reduce((n, m) => n + (m.used_items || []).filter((i) => i.urgency === "urgent" || i.urgency === "soon").length, 0),
      itemsThrownOut: spoiled.length,
      averageRating: rated.length ? Math.round(avg(rated.map((m) => m.rating)) * 10) / 10 : null,
      ratedMeals: rated.length,
    },
    liked: learned.liked,
    disliked: learned.disliked,
    learned,
    recentRatings: rated.slice(0, 10).map((m) => ({ recipe: m.recipe_name, rating: m.rating, cuisine: byId.get(m.recipe_id)?.cuisine || null })),
    recentlyCooked: meals.slice(0, 10).map((m) => m.recipe_id),
    pendingFollowUp: pending ? { id: pending.id, recipeId: pending.recipe_id, recipeName: pending.recipe_name, cookedAt: pending.cooked_at, rating: Number.isInteger(pending.rating) ? pending.rating : null, usedItems: pending.used_items || [], wentBad: pending.went_bad || [] } : null,
  };
}

/* ------------------------------ next-day reminder emails ------------------------------ */
// Meals to send "How was the ...?" about right now: one per person, cooked 14 to 48 hours ago,
// not rated, not followed up in the app, never reminded, and the person hasn't turned emails off.
export async function remindersDue(store, { now = Date.now() } = {}) {
  const meals = await store.select("meals", { rating: null, follow_up_done: false, reminded_at: null }, { order: "cooked_at", desc: true, limit: 500 });
  if (!meals.length) return [];
  const profiles = await store.select("profiles", {}, { columns: "user_id,email,reminders" });
  return pickDue(meals, new Map(profiles.map((p) => [p.user_id, p])), now);
}

// Checked again right before each email goes out: skip the meal if the person rated it, answered the
// follow-up or dismissed it in the app since the list was made.
export async function stillNeedsReminder(store, mealId) {
  const [m] = await store.select("meals", { id: mealId }, { columns: "rating,follow_up_done,reminded_at" });
  return !!m && m.rating == null && !m.follow_up_done && !m.reminded_at;
}

export async function markReminded(store, mealId, now = new Date()) {
  await store.update("meals", { id: mealId }, { reminded_at: now.toISOString() });
}

// A star tap from the email. Only fills the rating if it's still empty, so tapping twice (or an
// email scanner opening every link) can't overwrite what the person chose in the app.
export async function rateFromEmail(store, { userId, mealId, stars }) {
  if (!(Number.isInteger(stars) && stars >= 1 && stars <= 5)) throw Object.assign(new Error("Pick 1 to 5 stars."), { status: 400 });
  const [meal] = await store.select("meals", { user_id: userId, id: mealId });
  if (!meal) throw Object.assign(new Error("That meal wasn't found."), { status: 404 });
  if (meal.rating == null) {
    await store.update("meals", { user_id: userId, id: mealId }, { rating: stars });
    await logEvent(store, { id: userId }, { type: "rating", message: "Rated from the reminder email", data: { mealId, recipeId: meal.recipe_id, stars, source: "email" } });
  }
  return { recipeName: meal.recipe_name, rating: meal.rating ?? stars, already: meal.rating != null };
}

export async function stopReminders(store, userId) {
  await store.update("profiles", { user_id: userId }, { reminders: false });
}

/* ------------------------------ learning metrics (admin) ------------------------------ */
// The targets from Assignments #2 and #3, measured across everyone over the last 30 days:
//   cook rate     share of "tonight" suggestion sets that led to a cooked meal (target 60%)
//   precision@3   share of the 3 suggested recipes that got cooked within 2 days
//   freshness     share of finished perishables whose real end day was within 2 days of the estimate (target 80%)
export async function learningMetrics(store, { now = Date.now() } = {}) {
  const since = now - 30 * 864e5;
  const recent = (iso) => Date.parse(iso) >= since;
  const [events, meals, used, spoiled] = await Promise.all([
    store.select("events", { type: "impression" }, { order: "created_at", desc: true, limit: 5000, columns: "user_id,data,created_at" }),
    store.select("meals", {}, { order: "cooked_at", desc: true, limit: 5000, columns: "user_id,recipe_id,rec_id,source,cooked_at,rating" }),
    store.select("inventory_items", { status: "used" }, { columns: "purchased_on,max_days,ended_at,status,data", limit: 5000 }),
    store.select("inventory_items", { status: "spoiled" }, { columns: "purchased_on,max_days,ended_at,status,data", limit: 5000 }),
  ]);
  const shown = events.filter((e) => recent(e.created_at) && e.data && /^tonight/.test(e.data.source || ""));
  const cooked = meals.filter((m) => recent(m.cooked_at));
  const byRec = new Set(cooked.map((m) => m.rec_id).filter(Boolean));
  let hits = 0, slots = 0;
  for (const e of shown) {
    const t = Date.parse(e.created_at);
    for (const r of e.data.recipes || []) {
      slots++;
      if (cooked.some((m) => m.user_id === e.user_id && m.recipe_id === r.id && Date.parse(m.cooked_at) >= t && Date.parse(m.cooked_at) - t <= 2 * 864e5)) hits++;
    }
  }
  const finished = [...used, ...spoiled].filter(countsForShelfLife).filter((i) => i.ended_at && i.purchased_on && Number.isFinite(i.max_days) && recent(i.ended_at));
  // A spoiled item should have gone bad near the estimate; a used item shouldn't have outlasted it by much
  const close = finished.filter((i) => {
    const lasted = (Date.parse(i.ended_at) - Date.parse(i.purchased_on)) / 864e5;
    return i.status === "spoiled" ? Math.abs(lasted - i.max_days) <= 2 : lasted <= i.max_days + 2;
  });
  const pct = (a, b) => (b ? Math.round((a / b) * 100) : null);
  const people = new Set([...shown.map((e) => e.user_id), ...cooked.map((m) => m.user_id)]);
  return {
    days: 30,
    people: people.size,
    suggestionSets: shown.length,
    mealsCooked: cooked.length,
    mealsFromSuggestions: cooked.filter((m) => m.rec_id).length,
    cookRate: pct(shown.filter((e) => byRec.has(e.data.recId)).length, shown.length),
    precisionAt3: pct(hits, slots),
    freshnessWithin2Days: pct(close.length, finished.length),
    freshnessSample: finished.length,
    newRecipeShare: pct(shown.filter((e) => e.data.explored).length, shown.length),
  };
}

/* ------------------------------ Gmail beta access ------------------------------ */
// Google has no API for adding OAuth test users, so access is a request the admin approves by hand:
// add the address in Google Cloud, then mark it approved here.

export const GMAIL_TESTER_CAP = 100;
const gmailOk = (e) => /^[^\s@]{1,64}@[^\s@]{1,255}\.[^\s@]{2,}$/.test(e);

export async function gmailAccess(store, user) {
  const [row] = await store.select("gmail_access", { user_id: user.id });
  return row ? { status: row.status, gmailAddress: row.gmail_address, requestedAt: row.requested_at } : null;
}

export async function requestGmail(store, user, body) {
  const address = String(body.gmailAddress || "").trim().toLowerCase();
  if (!gmailOk(address)) throw Object.assign(new Error("Type the Gmail address you want us to scan."), { status: 400 });
  const existing = await gmailAccess(store, user);
  if (existing && existing.status !== "requested") {
    // Approved or declined already: changing the address would need the admin to redo Google's list
    throw Object.assign(new Error(existing.status === "approved" ? "You already have Gmail access." : "The Gmail beta is full right now."), { status: 409 });
  }
  await store.upsert("gmail_access", [{ user_id: user.id, signin_email: user.email, gmail_address: address, status: "requested", requested_at: new Date().toISOString() }], "user_id");
  return { ok: true, status: "requested", gmailAddress: address };
}

export async function listGmailRequests(store) {
  const rows = await store.select("gmail_access", {}, { order: "requested_at", limit: 1000 });
  return {
    requests: rows.map((r) => ({ userId: r.user_id, signinEmail: r.signin_email, gmailAddress: r.gmail_address, status: r.status, requestedAt: r.requested_at, decidedAt: r.decided_at })),
    approvedCount: rows.filter((r) => r.status === "approved").length,
    cap: GMAIL_TESTER_CAP,
  };
}

export async function decideGmail(store, body) {
  const status = body.status;
  if (!["approved", "declined", "requested"].includes(status)) throw Object.assign(new Error("Unknown decision."), { status: 400 });
  const userId = String(body.userId || "");
  if (status === "approved") {
    const { approvedCount } = await listGmailRequests(store);
    const [current] = await store.select("gmail_access", { user_id: userId });
    if (current && current.status !== "approved" && approvedCount >= GMAIL_TESTER_CAP) {
      throw Object.assign(new Error(`Google allows ${GMAIL_TESTER_CAP} test users; remove someone first.`), { status: 409 });
    }
  }
  const rows = await store.update("gmail_access", { user_id: userId }, { status, decided_at: status === "requested" ? null : new Date().toISOString() });
  if (!rows.length) throw Object.assign(new Error("That request wasn't found."), { status: 404 });
  return { ok: true };
}

/* ------------------------------ forwarding inbox ------------------------------ */
// People forward receipts to FridgeFit's own Gmail address. Each forwarded email belongs to whoever owns the
// address it came from: their sign-in email counts automatically; other addresses are confirmed by sending
// the inbox an email with a code, from that address.

const normEmail = (e) => String(e || "").trim().toLowerCase();

export async function listSenders(store, user) {
  // The sign-in email is already proven (it signed in), so it's added and verified the first time
  const mine = normEmail(user.email);
  if (gmailOk(mine)) {
    const [owner] = await store.select("receipt_senders", { email: mine });
    if (!owner) await store.insert("receipt_senders", [{ email: mine, user_id: user.id, verified: true }]);
  }
  const rows = await store.select("receipt_senders", { user_id: user.id }, { order: "created_at" });
  return rows.map((r) => ({ email: r.email, verified: !!r.verified, code: r.verified ? null : r.code }));
}

export async function addSender(store, user, body, makeCode) {
  const email = normEmail(body.email);
  if (!gmailOk(email)) throw Object.assign(new Error("That doesn't look like an email address."), { status: 400 });
  const [owner] = await store.select("receipt_senders", { email });
  if (owner && owner.user_id !== user.id) throw Object.assign(new Error("That address is already linked to another FridgeFit account."), { status: 409 });
  if (owner) return { email, verified: !!owner.verified, code: owner.verified ? null : owner.code };
  const code = makeCode();
  await store.insert("receipt_senders", [{ email, user_id: user.id, verified: false, code }]);
  return { email, verified: false, code };
}

export async function removeSender(store, user, body) {
  await store.remove("receipt_senders", { user_id: user.id, email: normEmail(body.email) });
  return { ok: true };
}

// Every known address → { userId, verified, code }, for matching inbox emails
export async function senderMap(store) {
  const rows = await store.select("receipt_senders", {}, { limit: 10000 });
  return new Map(rows.map((r) => [r.email, { userId: r.user_id, verified: !!r.verified, code: r.code }]));
}

export async function verifySender(store, email) {
  await store.update("receipt_senders", { email: normEmail(email) }, { verified: true, code: null });
}

export async function seenMessageIds(store) {
  const rows = await store.select("forwarded_seen", {}, { order: "seen_at", desc: true, limit: 5000, columns: "message_id" });
  return new Set(rows.map((r) => r.message_id));
}

export async function markSeen(store, userId, messageIds) {
  if (messageIds.length) await store.upsert("forwarded_seen", messageIds.map((id) => ({ message_id: id, user_id: userId })), "message_id");
}

export async function getSetting(store, key) {
  const [row] = await store.select("app_settings", { key });
  return row ? row.value : null;
}

export async function setSetting(store, key, value) {
  await store.upsert("app_settings", [{ key, value, updated_at: new Date().toISOString() }], "key");
}

/* ------------------------------ AI limit ------------------------------ */

export function today(now = new Date()) {
  return now.toISOString().slice(0, 10);   // UTC day; good enough for a daily cap
}

// Counts one AI call. Returns { allowed, count, limit }.
export async function chargeAI(store, user, limit, now = new Date()) {
  const result = await store.rpc("increment_ai_usage", { p_user: user.id, p_day: today(now) });
  const count = Number(Array.isArray(result) ? result[0] : result) || 0;
  return { allowed: count <= limit, count, limit };
}

/* ------------------------------ delete ------------------------------ */

const USER_TABLES = ["events", "recipe_marks", "meals", "inventory_items", "ai_usage", "gmail_access", "receipt_senders", "forwarded_seen", "profiles"];

// On Supabase, deleting the auth user cascades to every table; this also clears rows directly so
// the file backend (and any table added later without a cascade) is covered.
export async function deleteUserData(store, user) {
  for (const table of USER_TABLES) await store.remove(table, { user_id: user.id });
}
