// Recipes people add themselves: typed in, or imported from a photo or a link (the AI reads those, see
// ai.js importRecipe). Each is private to its author until they switch on "Share with the community".
// Shared recipes show up for everyone else in search and "Show similar" (not in tonight's AI picks),
// marked "Community · untested" until TESTED_BY people other than the author cook it and rate it 4 or 5.
//
// Storage: one row per recipe in the `user_recipes` table (lib/store.js: Supabase, or data/local-db.json
// on a laptop). The table itself is set up separately; the columns this code reads and writes are:
//   id text primary key ("u-..."), user_id uuid (author), name text, cuisine text, minutes int,
//   difficulty text, servings int, ingredients jsonb, steps jsonb, allergens text[], dislike_tags text[],
//   tags text[], origin text ("typed" | "photo" | "link"), source_url text, shared boolean,
//   created_at timestamptz, updated_at timestamptz
//
// Pure functions here (tested in test/user-recipes.test.js); server.js does the reading and writing.
await import("../public/lib/food.js");
await import("../public/lib/units.js");
const F = globalThis.FFFood;
const U = globalThis.FFUnits;

export const TESTED_BY = 3;          // people (not the author) who cooked it and rated it 4 or 5
export const ORIGINS = ["typed", "photo", "link"];
const DIFFICULTY = ["Easy", "Medium", "Hard"];

const clip = (v, n) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, n);
const slug = (t) => String(t || "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40);
// The catalog's own difficulty rule (scripts/import-mealdb.js), used when the person doesn't pick one
const difficultyFor = (steps, ingredientCount, minutes) =>
  steps <= 5 && ingredientCount <= 9 && (minutes || 0) <= 40 ? "Easy" : steps <= 10 && ingredientCount <= 15 && (minutes || 0) <= 120 ? "Medium" : "Hard";
const int = (v, lo, hi) => { const n = parseInt(v, 10); return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : null; };

// "2 cups rice" → { qty: "2 cups", name: "rice" }; a line with no amount → { qty: "", name: line }
export function splitIngredientLine(line) {
  let text = clip(line, 160).replace(/^[-*•·]\s*/, "");
  if (!text) return null;
  // "Salt, to taste" / "Pepper to taste": the amount is "to taste"
  const toTaste = /[,\s]+to taste\.?$/i.test(text);
  if (toTaste) text = text.replace(/[,\s]+to taste\.?$/i, "").trim();
  const a = U.parseAmount(text);
  if (a.qty == null || !a.rest) return { qty: toTaste ? "to taste" : "", name: text };
  // Containers count as part of the amount: "1 can chickpeas" → "1 can" + "chickpeas"
  const box = /^((?:cans?|tins?|jars?|packets?|packs?|bags?|boxes?|bottles?|bunch(?:es)?|heads?|cartons?)(?: of)?)\s+(.+)$/i.exec(a.rest);
  if (box && !a.unit) return { qty: `${text.slice(0, text.toLowerCase().indexOf(box[1].toLowerCase()))}${box[1].replace(/ of$/i, "")}`.trim(), name: box[2].replace(/\s+,/g, ",") };
  const name = a.rest.replace(/^of\s+/i, "").replace(/\s+,/g, ",");      // parseAmount can leave "onion , chopped"
  // The amount is everything before the food's first word: "1 onion, chopped" → "1"
  const at = text.toLowerCase().indexOf(a.rest.split(/[\s,]/)[0].toLowerCase());
  return { qty: (at > 0 ? text.slice(0, at) : text.slice(0, text.length - a.rest.length)).trim(), name };
}

export function isWebUrl(url) {
  try { const u = new URL(String(url)); return u.protocol === "https:" || u.protocol === "http:"; } catch { return false; }
}

/* What the person sent (from the form) → a clean recipe, or { error } saying what's missing.
   Allergens, pantry flags and dislike tags come from the shared food rules (lib/food.js), the same ones
   the catalog uses, plus any allergens the AI listed when it imported the recipe. */
export function normalizeRecipe(input = {}) {
  const name = clip(input.name, 120);
  if (!name) return { error: "Give the recipe a name." };
  const raw = Array.isArray(input.ingredients) ? input.ingredients : [];
  const used = new Set();
  const ingredients = raw.slice(0, 60).map((i) => (typeof i === "string" ? splitIngredientLine(i) : { qty: clip(i && i.qty, 60), name: clip(i && i.name, 100) }))
    .filter((i) => i && i.name)
    .map((i, n) => {
      const canonical = F.standardName(i.name);
      let key = slug(canonical || i.name) || `ing-${n + 1}`;
      if (used.has(key)) key = `${key}-${n + 1}`;
      used.add(key);
      return { key, name: i.name.charAt(0).toUpperCase() + i.name.slice(1), qty: i.qty || "to taste", canonical, pantry: F.isPantryStaple(i.name), allergens: F.allergensFor(i.name) };
    });
  if (!ingredients.length) return { error: "Add at least one ingredient." };
  const steps = (Array.isArray(input.steps) ? input.steps : []).map((s) => clip(String(s).replace(/^\s*(step\s*)?\d+[.):]\s*/i, ""), 600)).filter(Boolean).slice(0, 30);
  if (!steps.length) return { error: "Add at least one step." };
  const minutes = int(input.minutes, 1, 1440);
  const cuisine = clip(input.cuisine, 40) || null;
  const extraAllergens = (Array.isArray(input.allergens) ? input.allergens : []).map(String).filter((a) => F.COMMON_ALLERGIES.includes(a));
  const dislikeTags = [...new Set(ingredients.flatMap((i) => F.dislikesFor(i.name)))].sort();
  const origin = ORIGINS.includes(input.origin) ? input.origin : "typed";
  return {
    recipe: {
      name, cuisine, minutes,
      difficulty: DIFFICULTY.includes(input.difficulty) ? input.difficulty : difficultyFor(steps.length, ingredients.length, minutes),
      servings: int(input.servings, 1, 50),
      ingredients, steps,
      allergens: [...new Set([...ingredients.flatMap((i) => i.allergens), ...extraAllergens])].sort(),
      dislike_tags: dislikeTags,
      tags: [...new Set([cuisine, minutes && minutes <= 15 ? "15 min" : null, minutes && minutes <= 30 ? "30 min" : null,
        dislikeTags.includes("Very spicy food") ? "Spicy" : null].filter(Boolean))],
      origin,
      source_url: origin !== "typed" && isWebUrl(input.sourceUrl) ? String(input.sourceUrl).slice(0, 500) : null,
      shared: !!input.shared,
    },
  };
}

/* How many people other than the author cooked each recipe and rated it 4 or 5 (from the meals table) */
export function testedCounts(meals, authors) {
  const cooks = {};
  for (const m of meals || []) {
    if (!m || !authors[m.recipe_id] || m.user_id === authors[m.recipe_id] || !(Number(m.rating) >= 4)) continue;
    (cooks[m.recipe_id] ||= new Set()).add(m.user_id);
  }
  return Object.fromEntries(Object.entries(cooks).map(([id, s]) => [id, s.size]));
}

/* A stored row → the shape the ranking code uses for catalog recipes (lib/rank.js), plus `community`,
   which the app reads for the badge. The author's name and id are never sent to anyone else. */
export function toCatalogRow(row, viewerId, tested = 0) {
  const mine = row.user_id === viewerId;
  return {
    id: row.id, source: "community", name: row.name, cuisine: row.cuisine, category: null,
    minutes: row.minutes, difficulty: row.difficulty, servings: row.servings, image_url: null,
    source_url: row.source_url || null, video_url: null, tags: row.tags || [],
    ingredients: row.ingredients || [], steps: row.steps || [], allergens: row.allergens || [], dislike_tags: row.dislike_tags || [],
    community: { mine, shared: !!row.shared, testedBy: tested, tested: tested >= TESTED_BY, origin: row.origin || "typed" },
  };
}

/* Which stored rows a person sees: all of their own, and everyone else's shared ones */
export function visibleTo(rows, viewerId) {
  return (rows || []).filter((r) => r.user_id === viewerId || r.shared);
}

/* The useful text of a recipe web page, for the AI to read. Most recipe sites publish the recipe as
   schema.org "Recipe" data in the page; that's used when present, otherwise the page's visible text. */
export function recipeTextFromHtml(html, limit = 30000) {
  const page = String(html || "");
  const blocks = [...page.matchAll(/<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)].map((m) => m[1]);
  const recipes = [];
  const walk = (x) => {
    if (!x || typeof x !== "object") return;
    if (Array.isArray(x)) return x.forEach(walk);
    const type = [].concat(x["@type"] || []);
    if (type.includes("Recipe")) recipes.push(x);
    if (x["@graph"]) walk(x["@graph"]);
  };
  for (const b of blocks) { try { walk(JSON.parse(b.trim())); } catch { /* not valid JSON: skip */ } }
  if (recipes.length) {
    const r = recipes[0];
    const keep = ["name", "recipeCuisine", "recipeYield", "totalTime", "prepTime", "cookTime", "recipeIngredient", "recipeInstructions", "description"];
    return { kind: "structured", text: JSON.stringify(Object.fromEntries(keep.filter((k) => r[k] != null).map((k) => [k, r[k]]))).slice(0, limit) };
  }
  const title = (/<title[^>]*>([\s\S]*?)<\/title>/i.exec(page) || [])[1] || "";
  const text = page
    .replace(/<(script|style|noscript|svg|nav|footer|header|form)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<(br|p|li|h[1-6]|div|tr)[^>]*>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&#39;|&rsquo;/g, "'").replace(/&quot;|&ldquo;|&rdquo;/g, '"')
    .replace(/[ \t]+/g, " ").replace(/\n\s*\n+/g, "\n").trim();
  return { kind: "page", text: `${clip(title, 200)}\n${text}`.slice(0, limit) };
}

/* Private and local network addresses a link must never point to (the server fetches the page) */
export function isPrivateAddress(ip) {
  const a = String(ip || "").toLowerCase();
  if (a === "::1" || a === "::" || a.startsWith("fc") || a.startsWith("fd") || a.startsWith("fe80")) return true;
  const v4 = a.replace(/^::ffff:/, "");
  const m = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(v4);
  if (!m) return false;
  const [x, y] = [Number(m[1]), Number(m[2])];
  return x === 0 || x === 10 || x === 127 || (x === 169 && y === 254) || (x === 172 && y >= 16 && y <= 31) || (x === 192 && y === 168) || (x === 100 && y >= 64 && y <= 127) || x >= 224;
}
