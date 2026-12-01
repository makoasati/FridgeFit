// Recipes people add themselves: typed in, pasted as text, or imported from photos or a link (the AI reads
// those, see ai.js importRecipe). "Share with the community" is on by default; a shared recipe goes public
// once the AI check passes (ai.js checkRecipe: a real, complete, safe recipe, not offensive, not a
// duplicate). Public ones show up for everyone in tonight's picks, search and "Show similar", with the
// "Added by community" badge. REPORTS_TO_HIDE reports from other cooks hide one until an admin looks.
//
// Storage: one row per recipe in the `user_recipes` table (lib/store.js: Supabase, or data/local-db.json
// on a laptop). The table itself is set up separately; the columns this code reads and writes are:
//   id text primary key ("u-..."), user_id uuid (author), name text, cuisine text, minutes int,
//   difficulty text, servings int, ingredients jsonb, steps jsonb, allergens text[], dislike_tags text[],
//   tags text[], origin text ("typed" | "photo" | "link" | "text"), source_url text, shared boolean,
//   review_status text ("ok" | "rejected" | "unchecked"), review_note text, safety_note text,
//   duplicate_of text, hidden boolean, created_at timestamptz, updated_at timestamptz
// (db/migrations/008_community_recipes.sql). Reports are in `recipe_reports`.
//
// Pure functions here (tested in test/user-recipes.test.js); server.js does the reading and writing.
await import("../public/lib/ingredients.js");
await import("../public/lib/food.js");
await import("../public/lib/units.js");
const F = globalThis.FFFood;
const U = globalThis.FFUnits;

export const TESTED_BY = 3;          // people (not the author) who cooked it and rated it 4 or 5
export const ORIGINS = ["typed", "photo", "link", "text"];
export const REPORTS_TO_HIDE = 3;    // reports from different people that hide a community recipe
export const MIN_ANSWERS = 3;        // "Would you make it again?" answers before the % is shown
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
  // A size in brackets right after the amount stays with the amount: "2 cans (15 oz) chickpeas" →
  // "2 cans (15 oz)" + "chickpeas"; "1 (14 oz) can tomatoes" → "1 can (14 oz)" + "tomatoes"
  const size = /^([\d½¼¾⅓⅔⅛.,/\s-]+[a-z]*\.?)\s*(\([^)]{1,30}\))\s+(.+)$/i.exec(text);
  if (size) {
    const inner = splitIngredientLine(`${size[1].trim()} ${size[3]}`);
    if (inner && inner.qty && inner.qty !== "to taste") return { qty: `${inner.qty} ${size[2]}`, name: inner.name };
  }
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
      // The recipe page's own photo (a link to it on that site; nothing is uploaded or copied)
      image_url: origin === "link" && /^https:\/\//i.test(String(input.imageUrl || "")) && isWebUrl(input.imageUrl) ? String(input.imageUrl).slice(0, 1000) : null,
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
    minutes: row.minutes, difficulty: row.difficulty, servings: row.servings, image_url: row.image_url || null,
    source_url: row.source_url || null, video_url: null, tags: row.tags || [],
    // Food names are worked out again on every load, so a fix to the food rules (lib/food.js) reaches
    // recipes saved before it, e.g. "Farmers cheese" no longer matching any cheese in the kitchen
    ingredients: (row.ingredients || []).map((i) => (i && i.name ? { ...i, canonical: F.standardName(i.name), pantry: F.isPantryStaple(i.name) } : i)),
    steps: row.steps || [], allergens: row.allergens || [], dislike_tags: row.dislike_tags || [],
    community: {
      mine, shared: !!row.shared, testedBy: tested, tested: tested >= TESTED_BY, origin: row.origin || "typed",
      safetyNote: row.safety_note || null,
      // Only the author sees how the AI check went
      ...(mine ? { review: row.review_status || "unchecked", reviewNote: row.review_note || null, duplicateOf: row.duplicate_of || null, hidden: !!row.hidden, public: isPublic(row) } : {}),
    },
  };
}

/* Shared, passed the AI check, and not hidden by reports or an admin */
export const isPublic = (r) => !!(r && r.shared && r.review_status === "ok" && !r.hidden);

/* Which stored rows a person sees: all of their own, and everyone else's public ones */
export function visibleTo(rows, viewerId) {
  return (rows || []).filter((r) => r.user_id === viewerId || isPublic(r));
}

/* Recipes that might be the same dish, for the AI check to compare against: a similar name, or most of
   the same ingredients. catalog rows have { id, name, ingredients: [{ name, canonical }] }. */
const words = (t) => new Set(String(t || "").toLowerCase().replace(/[^a-z0-9 ]+/g, " ").split(" ").filter((w) => w.length > 2 && !["the", "and", "with", "easy", "best", "recipe"].includes(w)));
const foods = (r) => new Set((r.ingredients || []).filter((i) => !i.pantry).map((i) => String(i.canonical || i.name || "").toLowerCase()).filter(Boolean));
const overlap = (a, b) => { if (!a.size || !b.size) return 0; let n = 0; for (const x of a) if (b.has(x)) n++; return n / (a.size + b.size - n); };
export function duplicateCandidates(recipe, catalog, { exceptId = null, n = 5, minScore = 0.3, exceptUser = null } = {}) {
  const nameW = words(recipe.name);
  const foodW = foods(recipe);
  return (catalog || [])
    .filter((r) => r && r.id !== exceptId && !(exceptUser && r.user_id === exceptUser))
    .map((r) => ({ r, score: overlap(nameW, words(r.name)) * 0.6 + overlap(foodW, foods(r)) * 0.4 }))
    .filter((x) => x.score >= minScore)
    .sort((a, b) => b.score - a.score)
    .slice(0, n)
    .map(({ r, score }) => ({ id: r.id, name: r.name, score: Math.round(score * 100) / 100, ingredients: (r.ingredients || []).map((i) => i.name).slice(0, 25) }));
}

/* Numbers shown on every recipe: how many people saved it, and the share of cooks who'd make it again.
   marks: recipe_marks rows with mark "saved"; meals: rows with make_again true/false/null. */
export function recipeStats(marks, meals) {
  const out = {};
  const at = (id) => (out[id] ||= { saves: 0, makeAgainYes: 0, makeAgainAnswers: 0, makeAgainPct: null, _savers: new Set(), _cooks: new Map() });
  for (const m of marks || []) {
    if (!m || !m.recipe_id || m.mark && m.mark !== "saved") continue;
    at(m.recipe_id)._savers.add(m.user_id);
  }
  // One answer per person per recipe: their latest (meals come newest first)
  for (const m of meals || []) {
    if (!m || !m.recipe_id || typeof m.make_again !== "boolean") continue;
    const s = at(m.recipe_id);
    if (!s._cooks.has(m.user_id)) s._cooks.set(m.user_id, m.make_again);
  }
  for (const s of Object.values(out)) {
    s.saves = s._savers.size;
    s.makeAgainAnswers = s._cooks.size;
    s.makeAgainYes = [...s._cooks.values()].filter(Boolean).length;
    s.makeAgainPct = s.makeAgainAnswers >= MIN_ANSWERS ? Math.round((100 * s.makeAgainYes) / s.makeAgainAnswers) : null;
    delete s._savers; delete s._cooks;
  }
  return out;
}

/* The recipe's photo on a web page: schema.org Recipe "image" (a link, a list, an ImageObject, or a
   reference by "@id" to an ImageObject elsewhere in the page's data), and the page's share image
   (og:image, then twitter:image), which lazy-loading sites often have when nothing else is. Only https
   links (relative ones are made full), so a plain http schema.org image falls back to og:image.
   Sites often list several sizes, sometimes smallest first: the widest wins (from the ImageObject's
   width, or a size in the link such as ?fit=1200,800, ?w=1200 or -1200x800.jpg), and an image of
   unknown size counts as a full-size one, so a small thumbnail never beats the page's share image.
   On a tie the first wins, so the recipe's own image comes before the share image. */
function imagesFrom(value, byId = {}, depth = 0) {
  const out = [];
  for (const v of [].concat(value || [])) {
    if (typeof v === "string") out.push({ url: v });
    else if (v && typeof v === "object") {
      const url = v.url || v.contentUrl;
      if (typeof url === "string") out.push({ url, width: Number(v.width && (v.width.value ?? v.width)) || null });
      else if (v["@id"] && byId[v["@id"]] && depth < 2) out.push(...imagesFrom(byId[v["@id"]], byId, depth + 1));
    }
  }
  return out;
}
const decodeEntities = (t) => String(t).replace(/&amp;|&#0*38;|&#x0*26;/gi, "&").replace(/&#0*39;|&apos;/gi, "'").replace(/&quot;/gi, '"').trim();
function metaImages(page) {
  const out = [];
  for (const name of ["og:image:secure_url", "og:image", "og:image:url", "twitter:image", "twitter:image:src"]) {
    const re = new RegExp(`<meta[^>]+(?:property|name)=["']${name}["'][^>]*>`, "gi");
    for (const m of page.matchAll(re)) {
      const content = (/content=["']([^"']+)["']/i.exec(m[0]) || [])[1];
      if (content) out.push({ url: content });
    }
  }
  return out;
}
function widthInLink(u) {
  const q = u.searchParams;
  const pair = /^(\d+)[,x]\d+$/i.exec(q.get("fit") || q.get("resize") || "");
  const n = (pair && pair[1]) || q.get("w") || q.get("width") || (/-(\d{2,4})x\d{2,4}\.(?:jpe?g|png|webp|gif|avif)$/i.exec(u.pathname) || [])[1];
  return Number(n) || null;
}
const FULL_SIZE = 1000;
export function pageImage(page, recipe, pageUrl, byId = {}) {
  const html = String(page || "");
  const candidates = [...(recipe ? imagesFrom(recipe.image, byId).concat(imagesFrom(recipe.thumbnailUrl, byId)) : []), ...metaImages(html)];
  let best = null;
  for (const c of candidates) {
    let u;
    try { u = new URL(decodeEntities(c.url), pageUrl || undefined); } catch { continue; }   // not a link
    if (u.protocol !== "https:" || !u.hostname) continue;
    const width = c.width || widthInLink(u) || FULL_SIZE;
    if (!best || width > best.width) best = { url: u.toString().slice(0, 1000), width };
  }
  return best ? best.url : null;
}

/* The useful text of a recipe web page, for the AI to read. Most recipe sites publish the recipe as
   schema.org "Recipe" data in the page; that's used when present, otherwise the page's visible text.
   Also the recipe's photo, when the page has one. */
export function recipeTextFromHtml(html, limit = 30000, pageUrl = null) {
  const page = String(html || "");
  const blocks = [...page.matchAll(/<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)].map((m) => m[1]);
  const recipes = [];
  const byId = {};                       // nodes by "@id", so an image given as a reference can be found
  const walk = (x) => {
    if (!x || typeof x !== "object") return;
    if (Array.isArray(x)) return x.forEach(walk);
    if (typeof x["@id"] === "string" && !byId[x["@id"]]) byId[x["@id"]] = x;
    const type = [].concat(x["@type"] || []);
    if (type.includes("Recipe")) recipes.push(x);
    if (x["@graph"]) walk(x["@graph"]);
  };
  for (const b of blocks) { try { walk(JSON.parse(b.trim())); } catch { /* not valid JSON: skip */ } }
  if (recipes.length) {
    const r = recipes[0];
    const keep = ["name", "recipeCuisine", "recipeYield", "totalTime", "prepTime", "cookTime", "recipeIngredient", "recipeInstructions", "description"];
    return { kind: "structured", text: JSON.stringify(Object.fromEntries(keep.filter((k) => r[k] != null).map((k) => [k, r[k]]))).slice(0, limit), image: pageImage(page, r, pageUrl, byId) };
  }
  const title = (/<title[^>]*>([\s\S]*?)<\/title>/i.exec(page) || [])[1] || "";
  const text = page
    .replace(/<(script|style|noscript|svg|nav|footer|header|form)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<(br|p|li|h[1-6]|div|tr)[^>]*>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&#39;|&rsquo;/g, "'").replace(/&quot;|&ldquo;|&rdquo;/g, '"')
    .replace(/[ \t]+/g, " ").replace(/\n\s*\n+/g, "\n").trim();
  return { kind: "page", text: `${clip(title, 200)}\n${text}`.slice(0, limit), image: pageImage(page, null, pageUrl) };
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
