// Everything a signed-in person's data goes through: profile, groceries, saved/rejected recipes,
// the event log, the daily AI limit, and deleting the account. Takes a store from lib/store.js.

const STOCK = new Set(["have", "used", "spoiled", "removed"]);
const clip = (v, n) => (v == null ? null : String(v).slice(0, n));
const intOrNull = (v) => (Number.isFinite(Number(v)) && v !== null && v !== "" ? Math.round(Number(v)) : null);
const dateOrNull = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v || "")) ? String(v) : null);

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
  if (JSON.stringify(row).length > 50_000) throw Object.assign(new Error("Profile is too large."), { status: 413 });
  await store.upsert("profiles", [row], "user_id");
  return { ok: true };
}

// The app sends its whole current grocery list. Anything it sent is saved; anything that was
// "have" before and isn't in the list any more is marked removed (used/spoiled rows are left alone).
export async function syncInventory(store, user, body) {
  const items = Array.isArray(body.items) ? body.items.filter((i) => i && i.id && i.name) : [];
  if (items.length > 500) throw Object.assign(new Error("Too many items."), { status: 413 });
  const rows = items.map((i) => itemToRow(i, user.id));
  if (rows.length) await store.upsert("inventory_items", rows, "user_id,id");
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

const USER_TABLES = ["events", "recipe_marks", "meals", "inventory_items", "ai_usage", "profiles"];

// On Supabase, deleting the auth user cascades to every table; this also clears rows directly so
// the file backend (and any table added later without a cascade) is covered.
export async function deleteUserData(store, user) {
  for (const table of USER_TABLES) await store.remove(table, { user_id: user.id });
}
