// Storage for FridgeFit, with one small API and two backends:
//   - Supabase (Postgres over its REST API) when SUPABASE_URL and SUPABASE_SECRET_KEY are set
//   - a JSON file at data/local-db.json otherwise (laptop use and automated tests)
//
// API (all async):
//   select(table, match, { order, desc, limit })   match = { column: value } (equality only)
//   insert(table, rows)                             returns the inserted rows
//   upsert(table, rows, onConflict)                 onConflict = "col1,col2"
//   update(table, match, patch)                     returns the updated rows
//   remove(table, match)
//   rpc(name, args)                                 only increment_ai_usage is used
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

export function supabaseConfigured(env = process.env) {
  return !!(env.SUPABASE_URL && supabaseKey(env));
}

// New Supabase projects call it the "secret" key; older ones call it "service_role". Either works.
export function supabaseKey(env = process.env) {
  return (env.SUPABASE_SECRET_KEY || env.SUPABASE_SERVICE_ROLE_KEY || "").trim();
}

/* ------------------------------ Supabase ------------------------------ */

function supabaseStore(env, fetchImpl = fetch) {
  const base = env.SUPABASE_URL.replace(/\/+$/, "") + "/rest/v1";
  const key = supabaseKey(env);
  const headers = (extra = {}) => ({
    apikey: key,
    // Legacy service_role keys are JWTs and also go in Authorization; new sb_secret_ keys don't
    ...(key.startsWith("eyJ") ? { Authorization: `Bearer ${key}` } : {}),
    "Content-Type": "application/json",
    ...extra,
  });
  const filters = (match = {}) =>
    Object.entries(match).map(([k, v]) => `${encodeURIComponent(k)}=${v === null ? "is.null" : "eq." + encodeURIComponent(v)}`);

  async function call(method, url, { body, prefer } = {}) {
    const response = await fetchImpl(url, {
      method,
      headers: headers(prefer ? { Prefer: prefer } : {}),
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await response.text();
    if (!response.ok) {
      let detail = text;
      try { const j = JSON.parse(text); detail = j.message || j.error || text; } catch {}
      throw new Error(`Database error (${response.status}): ${detail}`);
    }
    return text ? JSON.parse(text) : null;
  }

  return {
    kind: "supabase",
    async select(table, match, { order, desc, limit, offset, columns } = {}) {
      const q = [`select=${encodeURIComponent(columns || "*")}`, ...filters(match)];
      if (order) q.push(`order=${encodeURIComponent(order)}.${desc ? "desc" : "asc"}`);
      if (limit) q.push(`limit=${limit}`);
      if (offset) q.push(`offset=${offset}`);
      return call("GET", `${base}/${table}?${q.join("&")}`);
    },
    insert: (table, rows) => call("POST", `${base}/${table}`, { body: rows, prefer: "return=representation" }),
    upsert: (table, rows, onConflict) =>
      call("POST", `${base}/${table}?on_conflict=${encodeURIComponent(onConflict)}`, { body: rows, prefer: "resolution=merge-duplicates,return=representation" }),
    update: (table, match, patch) => call("PATCH", `${base}/${table}?${filters(match).join("&")}`, { body: patch, prefer: "return=representation" }),
    remove: (table, match) => call("DELETE", `${base}/${table}?${filters(match).join("&")}`),
    rpc: (name, args) => call("POST", `${base}/rpc/${name}`, { body: args }),
  };
}

/* ------------------------------ JSON file ------------------------------ */

const DEFAULTS = {
  profiles: () => ({ prefs: {}, taste_answers: {}, setup_done: false }),
  inventory_items: () => ({ status: "have", high_risk: false, data: {} }),
  meals: () => ({ id: crypto.randomUUID(), cooked_at: new Date().toISOString(), swaps: [], used_items: [], went_bad: [], follow_up_done: false }),
  recipe_marks: () => ({}),
  events: () => ({}),
  recipes: () => ({ tags: [], ingredients: [], steps: [], allergens: [], dislike_tags: [] }),
  ai_usage: () => ({ count: 0 }),
  forwarded_seen: () => ({ seen_at: new Date().toISOString() }),
};
const TIMESTAMPED = new Set(["profiles", "inventory_items", "recipe_marks", "events", "recipes", "receipt_senders", "user_recipes", "recipe_reports"]);

function fileStore(file) {
  let db = null;
  let nextEventId = 1;
  const load = () => {
    if (db) return db;
    db = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : {};
    nextEventId = (db.events || []).reduce((m, e) => Math.max(m, e.id || 0), 0) + 1;
    return db;
  };
  const save = () => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(db, null, 1));
  };
  const rows = (table) => (load()[table] ||= []);
  const matches = (row, match = {}) => Object.entries(match).every(([k, v]) => (v === null ? row[k] == null : String(row[k]) === String(v)));
  const clone = (x) => JSON.parse(JSON.stringify(x));
  const fill = (table, row) => {
    const now = new Date().toISOString();
    const base = (DEFAULTS[table] || (() => ({})))();
    const out = { ...base, ...row };
    if (TIMESTAMPED.has(table)) { out.created_at ||= now; out.updated_at = now; }
    if (table === "events" && out.id == null) out.id = nextEventId++;
    return out;
  };

  return {
    kind: "file",
    async select(table, match, { order, desc, limit, offset } = {}) {
      let out = rows(table).filter((r) => matches(r, match));
      if (order) out = out.sort((a, b) => (a[order] > b[order] ? 1 : a[order] < b[order] ? -1 : 0) * (desc ? -1 : 1));
      if (offset) out = out.slice(offset);
      if (limit) out = out.slice(0, limit);
      return clone(out);
    },
    async insert(table, list) {
      const added = [].concat(list).map((r) => fill(table, r));
      rows(table).push(...added);
      save();
      return clone(added);
    },
    async upsert(table, list, onConflict) {
      const keys = onConflict.split(",").map((s) => s.trim());
      const out = [];
      for (const r of [].concat(list)) {
        const existing = rows(table).find((x) => keys.every((k) => String(x[k]) === String(r[k])));
        if (existing) {
          Object.assign(existing, r, TIMESTAMPED.has(table) ? { updated_at: new Date().toISOString() } : {});
          out.push(existing);
        } else {
          const row = fill(table, r);
          rows(table).push(row);
          out.push(row);
        }
      }
      save();
      return clone(out);
    },
    async update(table, match, patch) {
      const hit = rows(table).filter((r) => matches(r, match));
      hit.forEach((r) => Object.assign(r, patch, TIMESTAMPED.has(table) ? { updated_at: new Date().toISOString() } : {}));
      save();
      return clone(hit);
    },
    async remove(table, match) {
      load()[table] = rows(table).filter((r) => !matches(r, match));
      save();
      return null;
    },
    async rpc(name, args) {
      if (name !== "increment_ai_usage") throw new Error(`Unknown function ${name}`);
      let row = rows("ai_usage").find((r) => r.user_id === args.p_user && r.day === args.p_day);
      if (!row) rows("ai_usage").push((row = { user_id: args.p_user, day: args.p_day, count: 0 }));
      row.count += 1;
      save();
      return row.count;
    },
  };
}

export function createStore({ env = process.env, file, fetchImpl } = {}) {
  if (supabaseConfigured(env)) return supabaseStore(env, fetchImpl);
  return fileStore(file || path.resolve("data", "local-db.json"));
}
