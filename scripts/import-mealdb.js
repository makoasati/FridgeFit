// Imports TheMealDB's recipe catalog into FridgeFit's `recipes` table.
//
//   npm run import-recipes                  download (cached), clean up, save
//   npm run import-recipes -- --enrich      also improve steps, times and allergens with Claude (needs ANTHROPIC_API_KEY)
//   options: --refresh (download again)  --dry (don't save, just write the review file)  --limit 50
//
// Saves to Supabase when SUPABASE_URL and SUPABASE_SECRET_KEY are in .env, otherwise to data/local-db.json.
// Always writes data/review.csv for spot-checking. Working files stay in data/ (git-ignored):
// the catalog is TheMealDB's content, so it isn't committed to this public repo.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createStore } from "../lib/store.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const envFile = path.join(root, ".env");
if (fs.existsSync(envFile)) process.loadEnvFile(envFile);
await import("../public/lib/ingredients.js");
await import("../public/lib/food.js");
const F = globalThis.FFFood;

const args = process.argv.slice(2);
const flag = (name) => args.includes(`--${name}`);
const limitArg = args.includes("--limit") ? Number(args[args.indexOf("--limit") + 1]) : 0;

const DATA = path.join(root, "data");
const RAW_FILE = path.join(DATA, "mealdb-raw.json");
const ENRICH_CACHE = path.join(DATA, "mealdb-enrich-cache.json");
const REVIEW_FILE = path.join(DATA, "review.csv");
const KEY = (process.env.MEALDB_API_KEY || "1").trim();
const API = `https://www.themealdb.com/api/json/v1/${encodeURIComponent(KEY)}`;

/* ------------------------------ 1. download ------------------------------ */

async function download() {
  if (fs.existsSync(RAW_FILE) && !flag("refresh")) {
    const cached = JSON.parse(fs.readFileSync(RAW_FILE, "utf8"));
    console.log(`Using the cached download (${cached.length} recipes). Add --refresh to download again.`);
    return cached;
  }
  if (KEY === "1") console.log("Using TheMealDB's public test key. Public apps are expected to use a supporter key (MEALDB_API_KEY).");
  const meals = new Map();
  for (const letter of "abcdefghijklmnopqrstuvwxyz0123456789") {
    const res = await fetch(`${API}/search.php?f=${letter}`);
    if (!res.ok) throw new Error(`TheMealDB returned ${res.status} for "${letter}"`);
    const data = await res.json();
    for (const m of data.meals || []) meals.set(m.idMeal, m);
    process.stdout.write(`\rDownloaded ${meals.size} recipes…`);
    await new Promise((r) => setTimeout(r, 150));   // be polite
  }
  console.log("");
  const list = [...meals.values()];
  fs.mkdirSync(DATA, { recursive: true });
  fs.writeFileSync(RAW_FILE, JSON.stringify(list));
  return list;
}

/* ------------------------------ 2. clean up ------------------------------ */

// TheMealDB names are already capitalized: only tidy the spacing and make sure the first letter is a
// capital. (Capitalizing after every word boundary broke accented words: "Jamón" became "JamóN".)
const titleCase = (s) => {
  const t = String(s || "").trim().replace(/\s+/g, " ");
  return t ? t[0].toUpperCase() + t.slice(1) : t;
};
const slug = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

export function splitSteps(text) {
  const lines = String(text || "")
    .replace(/\r/g, "")
    .split(/\n+/)
    .map((l) => l.replace(/^\s*(step\s*\d+\s*[:.)-]?|\d+\s*[.)]|[-•▢*])\s*/i, "").trim())
    .filter((l) => l && !/^(step\s*)?\d+$/i.test(l) && !/^(ingredients?|method|directions?|instructions?)\s*:?$/i.test(l));
  // Long paragraphs become steps of one or two sentences, so each step fits on the cooking screen
  const steps = [];
  for (const line of lines) {
    if (line.length <= 260) { steps.push(line); continue; }
    const sentences = line.match(/[^.!?]+[.!?]+(\s|$)|[^.!?]+$/g) || [line];
    let current = "";
    for (const s of sentences.map((x) => x.trim()).filter(Boolean)) {
      if (current && (current + " " + s).length > 220) { steps.push(current); current = s; }
      else current = current ? `${current} ${s}` : s;
    }
    if (current) steps.push(current);
  }
  return steps;
}

// Waiting time (marinating, chilling, rising…) isn't cooking time: it's counted separately, so a recipe
// with a 12-hour marinade isn't a 12-hour weeknight dinner, it's one that needs planning ahead.
const WAITING = /marinat|chill|refrigerat|fridge|freez|rest|soak|prove|proof|rise|leave to|set aside|stand|cool|overnight|steep|infuse/;

// Active cooking time from the durations written in the method, plus prep. Claude refines it with --enrich.
// Returns { minutes, waitMinutes }.
export function estimateTime(text, ingredientCount) {
  const sentences = String(text || "").toLowerCase().replace(/\r/g, "").split(/(?<=[.!?])\s+|\n+/);
  let active = 0;
  let wait = 0;
  const re = /(\d+(?:\.\d+)?)(?:\s*(?:-|–|to|or)\s*(\d+(?:\.\d+)?))?\s*(hours?|hrs?|minutes?|mins?)\b/g;
  for (const s of sentences) {
    const waiting = WAITING.test(s);
    let m;
    re.lastIndex = 0;
    while ((m = re.exec(s))) {
      // For a range ("20-30 mins") use the middle, and never let one duration dominate absurdly
      const n = m[2] ? (Number(m[1]) + Number(m[2])) / 2 : Number(m[1]);
      const mins = Math.min(/^h/.test(m[3]) ? n * 60 : n, 24 * 60);
      if (waiting) wait += mins; else active += mins;
    }
    if (/overnight/.test(s)) wait += 480;
  }
  const prep = 5 + Math.min(20, ingredientCount * 1.5);
  return {
    minutes: Math.max(10, Math.min(300, Math.round((active + prep) / 5) * 5)),
    waitMinutes: Math.round(wait),
  };
}

function difficultyFor(steps, ingredientCount, minutes) {
  if (steps <= 5 && ingredientCount <= 9 && minutes <= 40) return "Easy";
  if (steps <= 10 && ingredientCount <= 15 && minutes <= 120) return "Medium";
  return "Hard";
}

// TheMealDB areas → the cuisine names the quiz uses
const CUISINE = { Chinese: "Chinese", Japanese: "Japanese", Thai: "Thai", Vietnamese: "Vietnamese", Malaysian: "Asian", Filipino: "Asian",
  Indian: "Indian", Mexican: "Mexican", Italian: "Italian", French: "French", Greek: "Greek", Spanish: "Spanish", Portuguese: "Mediterranean",
  Croatian: "Mediterranean", Turkish: "Middle Eastern", Egyptian: "Middle Eastern", Moroccan: "Middle Eastern", Tunisian: "Middle Eastern",
  Jamaican: "Caribbean", American: "American", Canadian: "American", British: "British", Irish: "British", Dutch: "European", Polish: "European",
  Russian: "European", Ukrainian: "European", Norwegian: "European", Kenyan: "African", Ethiopian: "Ethiopian" };

// Vegetarian is decided from the ingredients and the recipe name, never from TheMealDB's category alone
// (its "Vegetarian" category includes a potato salad with sausage).
const MEAT = /chicken|beef|pork|lamb|mutton|goat|turkey|bacon|\bham\b|sausage|chorizo|kabanos|kielbasa|pancetta|prosciutto|veal|duck|goose|venison|rabbit|mince|steak|salami|pepperoni|black pudding|suet|gelatin|\blard\b|oxtail|brisket|(chicken|beef|lamb|pork|bone) (stock|broth)/i;
const SEAFOOD = /fish|saltfish|salt cod|salmon|tuna|\bcod\b|haddock|prawn|shrimp|crab|lobster|mussel|clam|scallop|squid|calamari|octopus|anchov|sardine|mackerel|oyster|worcestershire|dashi|bonito/i;
const MEAT_CATEGORIES = new Set(["Beef", "Chicken", "Lamb", "Pork", "Goat", "Seafood"]);
const ANIMAL = /milk|cheese|butter|cream|yog(h)?urt|egg|honey|ghee|mayonnaise|custard|parmesan|feta|mozzarella/i;

export function transform(meal) {
  const ingredients = [];
  for (let i = 1; i <= 20; i++) {
    const name = (meal[`strIngredient${i}`] || "").trim();
    if (!name) continue;
    const measure = (meal[`strMeasure${i}`] || "").trim();
    const standard = F.standardName(name);
    const key = slug(standard) || `ing-${i}`;
    ingredients.push({
      key: ingredients.some((x) => x.key === key) ? `${key}-${i}` : key,
      name: titleCase(name),
      qty: measure || "to taste",
      canonical: standard,
      pantry: F.isPantryStaple(name),
      allergens: F.allergensFor(name),
    });
  }
  const steps = splitSteps(meal.strInstructions);
  const { minutes, waitMinutes } = estimateTime(meal.strInstructions, ingredients.length);
  const names = `${meal.strMeal} | ${ingredients.map((i) => i.name).join(" | ")}`;
  const vegetarian = !MEAT_CATEGORIES.has(meal.strCategory) && !MEAT.test(names) && !SEAFOOD.test(names);
  const vegan = vegetarian && !ANIMAL.test(names);
  const cuisine = CUISINE[meal.strArea] || (meal.strArea && meal.strArea !== "Unknown" ? meal.strArea : null);
  // TheMealDB's own "Vegetarian"/"Vegan" categories aren't trusted as tags; the check above decides
  const categoryTag = ["Vegetarian", "Vegan"].includes(meal.strCategory) ? null : meal.strCategory;
  const tags = [cuisine, categoryTag, minutes <= 15 ? "15 min" : null, minutes <= 30 ? "30 min" : null,
    waitMinutes >= 60 ? "Plan ahead" : null, vegetarian ? "Vegetarian" : null, vegan ? "Vegan" : null,
    ingredients.some((i) => F.dislikesFor(i.name).includes("Very spicy food")) ? "Spicy" : null].filter(Boolean);
  return {
    id: `mdb-${meal.idMeal}`,
    source: "themealdb",
    source_id: meal.idMeal,
    name: titleCase(meal.strMeal),
    cuisine,
    category: meal.strCategory || null,
    minutes,
    difficulty: difficultyFor(steps.length, ingredients.length, minutes),
    servings: null,
    image_url: meal.strMealThumb || null,
    source_url: meal.strSource || null,
    video_url: meal.strYoutube || null,
    tags: [...new Set(tags)],
    ingredients,
    steps,
    allergens: [...new Set(ingredients.flatMap((i) => i.allergens))].sort(),
    dislike_tags: [...new Set(ingredients.flatMap((i) => F.dislikesFor(i.name)))].sort(),
    enriched_by: null,
  };
}

/* ------------------------------ 3. enrich (optional) ------------------------------ */

async function enrich(recipes) {
  if (!process.env.ANTHROPIC_API_KEY) throw new Error("--enrich needs ANTHROPIC_API_KEY in .env");
  const { enrichRecipes } = await import("../ai.js");
  const config = JSON.parse(fs.readFileSync(path.join(root, "config.json"), "utf8"));
  const cache = fs.existsSync(ENRICH_CACHE) ? JSON.parse(fs.readFileSync(ENRICH_CACHE, "utf8")) : {};
  const todo = recipes.filter((r) => !cache[r.id]);
  console.log(`Enriching ${todo.length} recipe(s) with Claude (${recipes.length - todo.length} already cached)…`);
  const BATCH = 8;
  for (let i = 0; i < todo.length; i += BATCH) {
    const batch = todo.slice(i, i + BATCH);
    try {
      const result = await enrichRecipes(batch, config);
      for (const e of result.recipes) cache[e.id] = e;
      fs.writeFileSync(ENRICH_CACHE, JSON.stringify(cache));
      process.stdout.write(`\r  ${Math.min(i + BATCH, todo.length)} / ${todo.length}`);
    } catch (error) {
      console.log(`\n  Batch starting at ${i} failed: ${error.message}. It will be retried on the next run.`);
    }
  }
  console.log("");
  return recipes.map((r) => mergeEnrichment(r, cache[r.id]));
}

// Claude can improve steps, time, difficulty and servings, and add allergens and pantry flags.
// It can never remove an allergen the keyword rules found: the final list is the union.
export function mergeEnrichment(recipe, e) {
  if (!e) return recipe;
  const ingredients = recipe.ingredients.map((ing, i) => {
    const x = (e.ingredients || []).find((y) => y.index === i) || {};
    return {
      ...ing,
      canonical: x.standardName ? F.standardName(x.standardName) : ing.canonical,
      pantry: typeof x.pantryStaple === "boolean" ? x.pantryStaple || ing.pantry : ing.pantry,
      allergens: [...new Set([...ing.allergens, ...(x.allergens || [])])].sort(),
    };
  });
  const steps = Array.isArray(e.steps) && e.steps.length >= 2 ? e.steps.map((s) => String(s).trim()).filter(Boolean) : recipe.steps;
  const minutes = Number.isFinite(e.totalMinutes) && e.totalMinutes > 0 ? Math.round(e.totalMinutes) : recipe.minutes;
  const tags = recipe.tags.filter((t) => t !== "15 min" && t !== "30 min");
  if (minutes <= 15) tags.push("15 min");
  if (minutes <= 30) tags.push("30 min");
  return {
    ...recipe,
    ingredients,
    steps,
    minutes,
    difficulty: ["Easy", "Medium", "Hard"].includes(e.difficulty) ? e.difficulty : recipe.difficulty,
    servings: Number.isFinite(e.servings) ? e.servings : recipe.servings,
    tags: [...new Set(tags)],
    allergens: [...new Set([...recipe.allergens, ...ingredients.flatMap((i) => i.allergens), ...(e.allergens || [])])].sort(),
    enriched_by: e.model || "claude",
  };
}

/* ------------------------------ 4. review file ------------------------------ */

function writeReview(recipes) {
  const esc = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
  const head = ["id", "name", "cuisine", "category", "minutes", "difficulty", "steps", "allergens", "dislikes", "tags", "to buy (non-pantry ingredients)", "first step"];
  const rows = recipes.map((r) => [r.id, r.name, r.cuisine, r.category, r.minutes, r.difficulty, r.steps.length, r.allergens.join("; "),
    r.dislike_tags.join("; "), r.tags.join("; "), r.ingredients.filter((i) => !i.pantry).map((i) => i.canonical).join("; "), r.steps[0] || ""]);
  fs.writeFileSync(REVIEW_FILE, "﻿" + [head, ...rows].map((row) => row.map(esc).join(",")).join("\n"));
}

/* ------------------------------ run ------------------------------ */

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  let raw = await download();
  if (limitArg) raw = raw.slice(0, limitArg);
  let recipes = raw.map(transform).filter((r) => r.ingredients.length >= 2 && r.steps.length >= 1);
  console.log(`Cleaned up ${recipes.length} recipes (skipped ${raw.length - recipes.length} without ingredients or steps).`);
  if (flag("enrich")) recipes = await enrich(recipes);
  writeReview(recipes);
  console.log(`Review file: ${path.relative(root, REVIEW_FILE)}`);

  const stats = {
    "15 min or less": recipes.filter((r) => r.minutes <= 15).length,
    "30 min or less": recipes.filter((r) => r.minutes <= 30).length,
    Easy: recipes.filter((r) => r.difficulty === "Easy").length,
    Vegetarian: recipes.filter((r) => r.tags.includes("Vegetarian")).length,
    "with any allergen": recipes.filter((r) => r.allergens.length).length,
    enriched: recipes.filter((r) => r.enriched_by).length,
  };
  console.log(Object.entries(stats).map(([k, v]) => `  ${k}: ${v}`).join("\n"));

  if (flag("dry")) {
    console.log("Dry run: nothing saved.");
  } else {
    const store = createStore({ file: path.join(DATA, "local-db.json") });
    for (let i = 0; i < recipes.length; i += 100) {
      await store.upsert("recipes", recipes.slice(i, i + 100).map((r) => ({ ...r, updated_at: new Date().toISOString() })), "id");
    }
    console.log(`Saved ${recipes.length} recipes to ${store.kind === "supabase" ? "Supabase" : "data/local-db.json"}.`);
  }
}
