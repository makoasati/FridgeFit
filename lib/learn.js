// What FridgeFit has learned about one person, from what they did (Assignments #2-#4: "users cook,
// skip, or modify them, outcomes train the model"). Pure functions: the inputs are rows already
// loaded from the database, the output is a small profile the ranking (lib/rank.js), the AI prompt
// and the freshness estimates (public/scan.js) use.
//
// Signals and what each one changes:
//   rating 4-5 / 1-2 ........... that recipe and its cuisine up / down
//   "Make again" ................ that recipe becomes a favourite (strong boost, allowed to repeat)
//   "Took longer", "Too long" ... prefer quicker recipes
//   "Too hard" .................. prefer easier recipes
//   "Not in the mood" ........... that cuisine down for two weeks
//   "Don't like an ingredient" .. that ingredient is never suggested again
//   swapping an ingredient out .. twice or more: that ingredient counts against a recipe
//   "Went bad" / spoiled items .. that food's freshness estimate gets shorter for this person
//   used items .................. evidence the estimate wasn't too long
await import("../public/lib/ingredients.js");
await import("../public/lib/food.js");
const F = globalThis.FFFood;

const DAY = 864e5;
const clamp01 = (x) => Math.max(0, Math.min(1, x));
const avg = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;
const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

// "Don't like an ingredient: Cilantro" → { prompt: "Don't like an ingredient", detail: "Cilantro" }
export function parseReason(reason) {
  const text = String(reason || "").trim();
  const i = text.indexOf(":");
  return i < 0 ? { prompt: text, detail: "" } : { prompt: text.slice(0, i).trim(), detail: text.slice(i + 1).trim() };
}

// "spinach → kale" or "left out spinach" → "spinach"
export function swappedOut(swap) {
  const text = String(swap || "").trim();
  if (/^left out /i.test(text)) return text.slice(9).trim();
  const i = text.indexOf("→");
  return i < 0 ? "" : text.slice(0, i).trim();
}

/**
 * @param meals    rows from `meals` (newest first is fine): recipe_id, rating, follow_up, swaps, went_bad, cooked_at
 * @param marks    rows from `recipe_marks` with mark "rejected": recipe_id, reason, created_at
 * @param items    finished rows from `inventory_items` (status used or spoiled): name, canonical, purchased_on, ended_at, status
 * @param catalog  recipes (id, cuisine, minutes, difficulty), to turn recipe ids into cuisines
 * @param now      for "recent" (tests pass a fixed time)
 */
export function learnProfile({ meals = [], marks = [], items = [], catalog = [], now = Date.now() } = {}) {
  const byId = new Map(catalog.map((r) => [r.id, r]));
  const cuisineOf = (id) => byId.get(id)?.cuisine || null;
  const rated = meals.filter((m) => Number.isInteger(m.rating));
  const recipeNotes = (m) => (Array.isArray(m.follow_up?.recipe) ? m.follow_up.recipe : []);

  // Ratings → recipes and cuisines
  const cuisineRatings = {};
  for (const m of rated) {
    const c = cuisineOf(m.recipe_id);
    if (c) (cuisineRatings[c] ||= []).push(m.rating);
  }
  const likedCuisines = Object.entries(cuisineRatings).filter(([, xs]) => avg(xs) >= 4).map(([c]) => c);
  const dislikedCuisines = Object.entries(cuisineRatings).filter(([, xs]) => xs.length >= 2 && avg(xs) <= 2).map(([c]) => c);
  const favourites = [...new Set(meals.filter((m) => recipeNotes(m).includes("Make again")).map((m) => m.recipe_id))];

  // Rejections with reasons
  const rejections = marks.map((m) => ({ ...parseReason(m.reason), recipeId: m.recipe_id, at: Date.parse(m.created_at) || now }));
  const count = (prompt) => rejections.filter((r) => r.prompt === prompt).length;
  const tookLonger = meals.filter((m) => recipeNotes(m).includes("Took longer")).length;
  const recentMood = {};
  for (const r of rejections) {
    if (r.prompt !== "Not in the mood" || now - r.at > 14 * DAY) continue;
    const c = cuisineOf(r.recipeId);
    if (c) recentMood[c] = (recentMood[c] || 0) + 1;
  }
  const dislikedIngredients = [...new Set(rejections.filter((r) => r.prompt === "Don't like an ingredient" && r.detail).map((r) => r.detail.toLowerCase()))];

  // Swaps: an ingredient swapped out of two or more meals counts against recipes that use it
  const swapCounts = {};
  for (const m of meals) for (const s of m.swaps || []) {
    const food = swappedOut(s).toLowerCase();
    if (food) swapCounts[food] = (swapCounts[food] || 0) + 1;
  }
  const softAvoid = Object.entries(swapCounts).filter(([, n]) => n >= 2).map(([f]) => f);

  // Freshness: how many days this person's food actually lasted, per standard food name
  const lasted = {};
  for (const it of items) {
    const bought = Date.parse(it.purchased_on);
    const ended = Date.parse(it.ended_at);
    if (!Number.isFinite(bought) || !Number.isFinite(ended) || ended < bought) continue;
    const key = F.standardName(it.canonical || it.name);
    if (!key) continue;
    const days = Math.round((ended - bought) / DAY);
    (lasted[key] ||= { spoiled: [], used: [] })[it.status === "spoiled" ? "spoiled" : "used"].push(days);
  }
  for (const m of meals) for (const name of m.went_bad || []) {
    // Reported during cooking: it went bad by the day of the meal (no purchase date here, so it only counts as a flag)
    const key = F.standardName(name);
    if (key) (lasted[key] ||= { spoiled: [], used: [] }).flagged = ((lasted[key].flagged || 0) + 1);
  }
  const shelfLife = {};
  for (const [key, v] of Object.entries(lasted)) {
    if (!v.spoiled.length && !v.used.length) continue;
    shelfLife[key] = {
      spoiledAfter: v.spoiled.length ? median(v.spoiled) : null,     // typical day it went bad
      usedBy: v.used.length ? Math.max(...v.used) : null,             // longest it lasted and still got used
      n: v.spoiled.length + v.used.length,
    };
  }

  return {
    liked: { recipeIds: [...new Set(rated.filter((m) => m.rating >= 4).map((m) => m.recipe_id))], cuisines: likedCuisines },
    disliked: {
      recipeIds: [...new Set(rated.filter((m) => m.rating <= 2).map((m) => m.recipe_id))],
      ingredients: dislikedIngredients,
      cuisines: dislikedCuisines,
    },
    favourites,
    triedRecipeIds: [...new Set(meals.map((m) => m.recipe_id))],
    cuisineAverages: Object.fromEntries(Object.entries(cuisineRatings).map(([c, xs]) => [c, Math.round(avg(xs) * 10) / 10])),
    quicker: clamp01((count("Too long") + tookLonger) / 3),        // 0 = no signal, 1 = clearly wants quicker
    easier: clamp01(count("Too hard") / 3),
    moodSkips: recentMood,
    softAvoid,
    shelfLife,
    signals: rated.length + rejections.length + meals.length + items.length,
  };
}

// The freshness blend lives with the other shared food rules so the browser can use it too.
export const adjustShelfLife = (...args) => F.adjustShelfLife(...args);

// The few lines the AI gets about what this person has taught the app
export function learnedForAI(learned) {
  if (!learned || !learned.signals) return null;
  const out = {};
  if (learned.favourites?.length) out.makeAgainRecipeIds = learned.favourites.slice(0, 10);
  if (learned.liked?.cuisines?.length) out.cuisinesRatedHighly = learned.liked.cuisines;
  if (learned.disliked?.cuisines?.length) out.cuisinesRatedLow = learned.disliked.cuisines;
  if (learned.quicker >= 0.34) out.prefersQuickerRecipes = true;
  if (learned.easier >= 0.34) out.prefersEasierRecipes = true;
  const mood = Object.keys(learned.moodSkips || {});
  if (mood.length) out.recentlyNotInTheMoodFor = mood;
  if (learned.softAvoid?.length) out.oftenSwapsOut = learned.softAvoid;
  return Object.keys(out).length ? out : null;
}

// A rating guess shown on a card before the person has rated anything like it (Assignment #4):
// half what everyone gave this recipe, half what this person gives the cuisine. Null without data.
export function predictRating(recipe, learned, global) {
  const mine = learned?.cuisineAverages?.[recipe.cuisine];
  const theirs = global?.[recipe.id]?.avgRating;
  const parts = [mine, theirs].filter(Number.isFinite);
  return parts.length ? Math.round(avg(parts) * 10) / 10 : null;
}

// Everyone's meals, boiled down per recipe: how often it gets cooked and how it's rated.
// cookScore is about 0 for an average recipe, up to +2 for one people cook and love.
// Day one, before anyone has rated anything: a rough guess from the setup answers, so every card can
// show one. Starts at 3.5; a cuisine they picked +0.5; Yes / No on an example dish of that cuisine
// +/-0.3 each. Rounded to the half star and kept between 2.5 and 4.5, because it's only a guess.
// covers(pick, cuisine) says whether a picked cuisine (or group, "East & Southeast Asian") includes this one.
export function earlyRating(recipe, prefs, tasteAnswers, covers = (a, b) => a === b) {
  if (!recipe?.cuisine) return null;
  let r = 3.5;
  if ((prefs?.cuisines || []).some((c) => covers(c, recipe.cuisine))) r += 0.5;
  for (const t of tasteAnswers || []) {
    if (!t?.cuisine || !(t.cuisine === recipe.cuisine || covers(t.cuisine, recipe.cuisine))) continue;
    r += t.answer === "yes" ? 0.3 : t.answer === "no" ? -0.3 : 0;
  }
  return Math.min(4.5, Math.max(2.5, Math.round(r * 2) / 2));
}

export function globalStats(meals) {
  const per = {};
  for (const m of meals) {
    const r = (per[m.recipe_id] ||= { cooks: 0, ratings: [] });
    r.cooks += 1;
    if (Number.isInteger(m.rating)) r.ratings.push(m.rating);
  }
  const out = {};
  for (const [id, r] of Object.entries(per)) {
    const avgRating = r.ratings.length ? avg(r.ratings) : null;
    out[id] = {
      cooks: r.cooks,
      avgRating: avgRating === null ? null : Math.round(avgRating * 10) / 10,
      cookScore: Math.min(2, Math.log2(1 + r.cooks) * 0.5 + (avgRating === null ? 0 : (avgRating - 3) * 0.5)),
    };
  }
  return out;
}
