// Seeds the FridgeFit community: about 60 cooks with their own tastes, some of whom added recipes from
// real recipe pages, and their ratings, "make again" answers and saves. Gives the community score and
// "For you" (lib/taste.js) something to work with from day one.
//
//   node scripts/seed-community.js --import         read the recipe pages in SEED_LINKS (AI) → data/seed-recipes.json
//   node scripts/seed-community.js --local          write the cooks to data/local-db.json (laptop mode)
//   node scripts/seed-community.js --live           write the cooks to Supabase (needs SUPABASE_URL + secret key)
//   node scripts/remove-seed.js --live              removes every seeded cook and everything they added
//
// Cooks get emails on SEED_DOMAIN, so they can be found and removed together. Reminders are off and
// their meals are marked followed up, so nothing ever emails them. Same input, same cooks and ratings
// (seeded random numbers), so a re-run after remove-seed gives the same community.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = new Set(process.argv.slice(2));
if (fs.existsSync(path.join(root, ".env"))) process.loadEnvFile(path.join(root, ".env"));
if (args.has("--local")) for (const k of ["SUPABASE_URL", "SUPABASE_SECRET_KEY", "SUPABASE_SERVICE_ROLE_KEY"]) process.env[k] = "";

const { createStore, supabaseConfigured, supabaseKey } = await import("../lib/store.js");
const R = await import("../lib/user-recipes.js");
const F = globalThis.FFFood;

export const SEED_DOMAIN = "seed.fridgefit.app";
const RECIPES_FILE = path.join(root, "data", "seed-recipes.json");
const SEED_LINKS = [
  "https://simplyhomecooked.com/juicy-air-fryer-steak-bites/",
  "https://simplyhomecooked.com/chicken-fritters/",
  "https://simplyhomecooked.com/chicken-broccoli-alfredo-recipe/",
  "https://simplyhomecooked.com/egg-roll-in-a-bowl/",
  "https://simplyhomecooked.com/bang-bang-shrimp-recipe/",
  "https://simplyhomecooked.com/garlic-butter-chicken-bites/",
  "https://simplyhomecooked.com/cedar-plank-salmon/",
  "https://simplyhomecooked.com/shrimp-lo-mein/",
  "https://simplyhomecooked.com/teriyaki-chicken/",
  "https://simplyhomecooked.com/chicken-crust-pizza/",
  "https://simplyhomecooked.com/easy-beef-chili-recipe/",
  "https://simplyhomecooked.com/shrimp-pasta-salad/",
  "https://simplyhomecooked.com/baked-chicken-drumsticks/",
  "https://simplyhomecooked.com/spaghetti-carbonara-recipe/",
  "https://simplyhomecooked.com/rib-eye-steak/",
];

/* ------------------------------ 1. import the recipe pages (AI) ------------------------------ */
async function importAll() {
  const { importRecipe } = await import("../ai.js");
  const config = JSON.parse(fs.readFileSync(path.join(root, "config.json"), "utf8"));
  const done = fs.existsSync(RECIPES_FILE) ? JSON.parse(fs.readFileSync(RECIPES_FILE, "utf8")) : [];
  for (const url of SEED_LINKS) {
    if (done.some((d) => d.sourceUrl === url)) { console.log(`have   ${url}`); continue; }
    const res = await fetch(url, { headers: { "User-Agent": "Mozilla/5.0 (compatible; FridgeFit recipe import)", Accept: "text/html" }, signal: AbortSignal.timeout(15_000) });
    if (!res.ok) { console.log(`FAILED ${url}: error ${res.status}`); continue; }
    const page = R.recipeTextFromHtml(await res.text(), 30000, url);
    const started = Date.now();
    const out = (await importRecipe({ url, text: page.text }, config)).toolInput;
    if (!out.found) { console.log(`FAILED ${url}: ${out.problem}`); continue; }
    done.push({
      name: out.name, cuisine: out.cuisine, minutes: out.totalMinutes, difficulty: out.difficulty, servings: out.servings,
      ingredients: out.ingredients.map((i) => `${i.amount && i.amount !== "to taste" ? `${i.amount} ` : ""}${i.name}${i.amount === "to taste" ? ", to taste" : ""}`),
      steps: out.steps, allergens: out.allergens, origin: "link", sourceUrl: url, imageUrl: page.image,
    });
    fs.writeFileSync(RECIPES_FILE, JSON.stringify(done, null, 1));
    console.log(`ok     ${out.name} (${((Date.now() - started) / 1000).toFixed(1)}s, ${out.ingredients.length} ingredients, ${out.steps.length} steps${page.image ? ", photo" : ""})`);
  }
  return done;
}

/* ------------------------------ 2. the cooks ------------------------------ */
// A small seeded random generator, so the same run gives the same community
function rng(seed) {
  let s = crypto.createHash("sha256").update(String(seed)).digest().readUInt32LE(0) || 1;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
}
const rand = rng("fridgefit-community-v1");
const pick = (xs) => xs[Math.floor(rand() * xs.length)];
const between = (a, b) => a + Math.floor(rand() * (b - a + 1));
const normal = () => Math.sqrt(-2 * Math.log(rand() || 1e-9)) * Math.cos(2 * Math.PI * rand());

// Tastes. cuisines are setup's own names; likes / skips are recipe categories (catalog) or words in the name.
const PERSONAS = [
  { kind: "comfort", cuisines: ["American", "British", "Italian"], likes: ["Beef", "Chicken", "Pasta", "Pork", "chili", "steak", "pizza"], skips: ["Vegan", "Seafood"], time: "45 min", skill: "Comfortable" },
  { kind: "asian", cuisines: ["East & Southeast Asian", "Indian"], likes: ["Chicken", "Seafood", "lo mein", "teriyaki", "egg roll", "curry"], skips: ["Dessert"], time: "30 min", skill: "Comfortable" },
  { kind: "mediterranean", cuisines: ["Mediterranean", "Middle Eastern", "Greek"], likes: ["Vegetarian", "Seafood", "Lamb", "salmon"], skips: ["Pork"], time: "45 min", skill: "Comfortable" },
  { kind: "spice", cuisines: ["Indian", "Mexican", "Caribbean", "Thai"], likes: ["Chicken", "Beef", "chili", "bang bang", "curry"], skips: ["Dessert", "Side"], time: "30 min", skill: "Confident" },
  { kind: "vegetarian", cuisines: ["Italian", "Indian", "Mediterranean"], diets: ["Vegetarian"], likes: ["Vegetarian", "Pasta", "Side"], skips: [], time: "30 min", skill: "Comfortable" },
  { kind: "quick-protein", cuisines: ["American", "Mexican"], likes: ["Chicken", "Beef", "bites", "air fryer", "drumsticks"], skips: ["Dessert", "Starter"], time: "20 min", skill: "Beginner" },
  { kind: "european", cuisines: ["French", "Italian", "Spanish", "European"], likes: ["Seafood", "Pasta", "Dessert", "carbonara", "steak"], skips: [], time: "1 hour", skill: "Confident" },
  { kind: "seafood", cuisines: ["East & Southeast Asian", "Mediterranean", "Spanish"], likes: ["Seafood", "shrimp", "salmon"], skips: ["Lamb", "Goat"], time: "30 min", skill: "Comfortable" },
  { kind: "baker", cuisines: ["British", "French", "American"], likes: ["Dessert", "Breakfast"], skips: ["Seafood"], time: "1 hour", skill: "Comfortable" },
  { kind: "latin", cuisines: ["Latin American", "Mexican", "Caribbean"], likes: ["Beef", "Chicken", "Pork", "chili"], skips: ["Dessert"], time: "45 min", skill: "Comfortable" },
];
const FIRST = ["Maya", "Liam", "Priya", "Noah", "Sofia", "Ethan", "Aisha", "Lucas", "Mei", "Daniel", "Zara", "Omar", "Elena", "Marcus", "Hana", "Diego",
  "Chloe", "Ravi", "Grace", "Mateo", "Nora", "Samuel", "Leila", "Jonah", "Ines", "Kenji", "Amara", "Theo", "Lucia", "Aaron", "Yara", "Felix",
  "Naomi", "Hugo", "Asha", "Caleb", "Rosa", "Kai", "Fatima", "Owen", "Julia", "Arjun", "Ivy", "Mason", "Selin", "Andre", "Clara", "Tomas",
  "Lena", "Victor", "Mira", "Isaac", "Dalia", "Ben", "Sana", "Leo", "Alma", "Nico", "Ruth", "Emil"];
const LAST = ["Chen", "Patel", "Garcia", "Kim", "Okafor", "Rossi", "Nguyen", "Silva", "Cohen", "Haddad", "Novak", "Tanaka", "Moreno", "Walsh", "Ibrahim",
  "Larsen", "Dubois", "Mensah", "Costa", "Ahmed", "Fischer", "Lopez", "Sato", "Reyes", "Murphy", "Khan", "Berg", "Russo", "Yilmaz", "Adeyemi"];

function makeCooks(n = 60) {
  return Array.from({ length: n }, (_, i) => {
    const p = PERSONAS[i % PERSONAS.length];
    const first = FIRST[i % FIRST.length];
    const last = LAST[(i * 7) % LAST.length];
    // Each cook keeps the persona's core but adds or drops a cuisine, so tastes overlap without being identical
    const extra = pick(["American", "Italian", "Mexican", "East & Southeast Asian", "Indian", "Mediterranean", "French", "Thai", "Japanese", "Greek"]);
    const cuisines = [...new Set(rand() < 0.6 ? [...p.cuisines, extra] : p.cuisines.slice(0, Math.max(2, p.cuisines.length - 1)))];
    return {
      email: `${first}.${last}.${i + 1}`.toLowerCase() + `@${SEED_DOMAIN}`, first, persona: p,
      prefs: {
        time: p.time, diets: p.diets || [], skill: p.skill, units: "us", budget: pick(["Under $50 / week", "$50–$100 / week", "$100–$150 / week"]),
        custom: { cuisines: [], allergies: [] }, cuisines, dislikes: ["No dislikes"], allergies: ["No allergies"],
      },
      activity: 0.5 + rand(),                          // some cooks cook (and rate) a lot more than others
    };
  });
}

/* ------------------------------ 3. who cooks and rates what ------------------------------ */
const covers = (pickName, cuisine) => !!F.cuisineCovers(pickName, cuisine);
function affinity(cook, recipe) {
  const p = cook.persona;
  const name = String(recipe.name || "").toLowerCase();
  let a = 0;
  if (recipe.cuisine && cook.prefs.cuisines.some((c) => covers(c, recipe.cuisine))) a += 0.8;
  if (p.likes.some((l) => recipe.category === l || name.includes(l.toLowerCase()))) a += 0.6;
  if (p.skips.some((l) => recipe.category === l || name.includes(l.toLowerCase()))) a -= 0.9;
  if (cook.prefs.time === "20 min" && recipe.minutes > 40) a -= 0.6;
  return a;
}
const allowedFor = (cook, recipe) => !(cook.prefs.diets || []).some((d) => F.dietBlocks(d, recipe));

function plan(cooks, catalog, community) {
  // Ratings cluster on a pool of recipes people actually cook, so tastes overlap and can be compared
  const withPhotos = catalog.filter((r) => r.image_url && (r.steps || []).length >= 3);
  const pool = [...community, ...[...withPhotos].sort(() => rand() - 0.5).slice(0, 220)];
  const quality = new Map(pool.map((r) => [r.id, normal() * 0.5 + (r.user_id ? 0.2 : 0)]));   // some recipes are just better
  const meals = [];
  const saves = [];
  const now = Date.now();
  for (const cook of cooks) {
    const options = pool.filter((r) => allowedFor(cook, r) && !(r.user_id && r.user_id === cook.id));
    const weighted = options.map((r) => ({ r, w: Math.exp(1.4 * affinity(cook, r)) * (r.user_id ? 1.8 : 1) * rand() }));
    const count = Math.round(between(10, 22) * cook.activity);
    for (const { r } of weighted.sort((a, b) => b.w - a.w).slice(0, count)) {
      const score = 3.35 + quality.get(r.id) + 0.75 * affinity(cook, r) + normal() * 0.8;
      const rating = Math.max(1, Math.min(5, Math.round(score)));
      const makeAgain = rating >= 4 ? rand() < 0.92 : rating === 3 ? rand() < 0.35 : rand() < 0.05;
      const cookedAt = new Date(now - between(1, 80) * 864e5 - between(0, 600) * 6e4).toISOString();
      meals.push({ user_id: cook.id, recipe_id: r.id, recipe_name: r.name, cooked_at: cookedAt, rating, make_again: makeAgain,
        follow_up: { taste: rating, seeded: true }, follow_up_done: true, source: pick(["tonight", "tonight", "search", "saved", "similar"]) });
      if (rating >= 4 && rand() < 0.3) saves.push({ user_id: cook.id, recipe_id: r.id, mark: "saved", reason: null });
    }
    // Saved for later, not cooked yet
    for (const { r } of weighted.slice(count, count + between(0, 3))) if (rand() < 0.5) saves.push({ user_id: cook.id, recipe_id: r.id, mark: "saved", reason: null });
  }
  return { meals, saves };
}

/* ------------------------------ 4. write ------------------------------ */
async function authAdmin() {
  const base = process.env.SUPABASE_URL.replace(/\/+$/, "") + "/auth/v1/admin/users";
  const key = supabaseKey();
  const headers = { apikey: key, ...(key.startsWith("eyJ") ? { Authorization: `Bearer ${key}` } : {}), "Content-Type": "application/json" };
  return { base, headers };
}
async function existingSeedUsers() {
  const { base, headers } = await authAdmin();
  const out = [];
  for (let page = 1; page < 50; page++) {
    const res = await fetch(`${base}?per_page=200&page=${page}`, { headers });
    if (!res.ok) throw new Error(`Couldn't list users (${res.status}): ${await res.text()}`);
    const users = (await res.json()).users || [];
    out.push(...users.filter((u) => String(u.email || "").endsWith("@" + SEED_DOMAIN)));
    if (users.length < 200) break;
  }
  return out;
}
async function createAuthUser(email) {
  const { base, headers } = await authAdmin();
  const res = await fetch(base, { method: "POST", headers, body: JSON.stringify({ email, email_confirm: true, user_metadata: { seeded: true } }) });
  if (!res.ok) throw new Error(`Couldn't create ${email} (${res.status}): ${await res.text()}`);
  return (await res.json()).id;
}
const chunks = (xs, n = 400) => Array.from({ length: Math.ceil(xs.length / n) }, (_, i) => xs.slice(i * n, i * n + n));

async function seed(live) {
  if (live && !supabaseConfigured()) throw new Error("--live needs SUPABASE_URL and SUPABASE_SECRET_KEY in .env");
  if (!fs.existsSync(RECIPES_FILE)) throw new Error("Run with --import first (reads the recipe pages).");
  const store = createStore({ file: path.join(root, "data", "local-db.json") });
  const drafts = JSON.parse(fs.readFileSync(RECIPES_FILE, "utf8"));
  const cooks = makeCooks(60);

  if (live) {
    const already = await existingSeedUsers();
    if (already.length) throw new Error(`${already.length} seeded cooks already exist. Run node scripts/remove-seed.js --live first to seed again.`);
    for (const c of cooks) c.id = await createAuthUser(c.email);
  } else {
    const have = await store.select("profiles", {});
    if (have.some((p) => String(p.email || "").endsWith("@" + SEED_DOMAIN))) throw new Error("This local database is already seeded.");
    for (const c of cooks) c.id = crypto.randomUUID();
  }
  console.log(`${cooks.length} cooks`);
  await store.upsert("profiles", cooks.map((c) => ({ user_id: c.id, email: c.email, prefs: c.prefs, taste_answers: {}, setup_done: true, ...(live ? { reminders: false } : {}) })), "user_id");

  // Their recipes: the imported pages, shared and public, spread over 5 cooks with matching tastes
  const contributors = [cooks[0], cooks[1], cooks[5], cooks[6], cooks[7]];
  const rows = drafts.map((d, i) => {
    const { recipe, error } = R.normalizeRecipe({ ...d, shared: true });
    if (error) throw new Error(`${d.name}: ${error}`);
    const author = contributors[i % contributors.length];
    const id = `u-${crypto.createHash("sha256").update(d.sourceUrl).digest("hex").slice(0, 16)}`;
    return { ...recipe, id, user_id: author.id, review_status: "ok", review_note: null, safety_note: null, duplicate_of: null, hidden: false,
      created_at: new Date(Date.now() - between(20, 90) * 864e5).toISOString() };
  });
  await store.upsert("user_recipes", rows, "id");
  console.log(`${rows.length} recipes added by ${contributors.map((c) => c.first).join(", ")}`);

  const catalog = await store.select("recipes", {}, { limit: 5000 });
  const { meals, saves } = plan(cooks, catalog, rows);
  for (const part of chunks(meals)) await store.insert("meals", part);
  const uniqueSaves = [...new Map(saves.map((s) => [`${s.user_id}|${s.recipe_id}`, s])).values()];
  for (const part of chunks(uniqueSaves)) await store.upsert("recipe_marks", part, "user_id,recipe_id,mark");
  const rated = new Set(meals.map((m) => m.recipe_id));
  console.log(`${meals.length} meals rated across ${rated.size} recipes, ${uniqueSaves.length} saves`);
  const avg = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;
  console.log(`average rating ${avg(meals.map((m) => m.rating)).toFixed(2)}, ${Math.round(100 * meals.filter((m) => m.make_again).length / meals.length)}% would make again`);
  for (const r of rows) {
    const mine = meals.filter((m) => m.recipe_id === r.id);
    console.log(`  ${r.name.padEnd(42)} ${mine.length} ratings, avg ${mine.length ? avg(mine.map((m) => m.rating)).toFixed(1) : "-"}`);
  }
}

if (args.has("--import")) await importAll();
else if (args.has("--local") || args.has("--live")) await seed(args.has("--live"));
else console.log("Use --import, --local or --live (see the top of this file).");
