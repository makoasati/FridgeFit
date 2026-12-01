// Removes every seeded cook (emails on seed.fridgefit.app, see scripts/seed-community.js) and everything
// they added: profiles, recipes, meals, ratings and saves.
//   node scripts/remove-seed.js --live      Supabase: deleting the accounts deletes their data (on delete cascade)
//   node scripts/remove-seed.js --local     data/local-db.json
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = new Set(process.argv.slice(2));
if (fs.existsSync(path.join(root, ".env"))) process.loadEnvFile(path.join(root, ".env"));
const SEED_DOMAIN = "seed.fridgefit.app";
const isSeed = (email) => String(email || "").toLowerCase().endsWith("@" + SEED_DOMAIN);

if (args.has("--local")) {
  const file = path.join(root, "data", "local-db.json");
  const db = JSON.parse(fs.readFileSync(file, "utf8"));
  const ids = new Set((db.profiles || []).filter((p) => isSeed(p.email)).map((p) => p.user_id));
  for (const t of ["profiles", "user_recipes", "meals", "recipe_marks", "recipe_reports", "inventory_items", "events"]) {
    if (db[t]) db[t] = db[t].filter((r) => !ids.has(r.user_id));
  }
  fs.writeFileSync(file, JSON.stringify(db, null, 1));
  console.log(`Removed ${ids.size} seeded cooks from the local database.`);
} else if (args.has("--live")) {
  const { supabaseKey } = await import("../lib/store.js");
  const base = process.env.SUPABASE_URL.replace(/\/+$/, "") + "/auth/v1/admin/users";
  const key = supabaseKey();
  const headers = { apikey: key, ...(key.startsWith("eyJ") ? { Authorization: `Bearer ${key}` } : {}) };
  const seeded = [];
  for (let page = 1; page < 50; page++) {
    const users = ((await (await fetch(`${base}?per_page=200&page=${page}`, { headers })).json()).users) || [];
    seeded.push(...users.filter((u) => isSeed(u.email)));
    if (users.length < 200) break;
  }
  let removed = 0;
  for (const u of seeded) {
    const res = await fetch(`${base}/${u.id}`, { method: "DELETE", headers });
    if (res.ok) removed++;
    else console.log(`Couldn't remove ${u.email}: ${res.status} ${await res.text()}`);
  }
  console.log(`Removed ${removed} of ${seeded.length} seeded cooks (their recipes, meals and saves go with them).`);
} else {
  console.log("Use --local or --live.");
}
