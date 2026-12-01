// Recipe matching and ranking over the whole catalog. Code does this part, not the AI: it's fast,
// free, and the same every time. The AI then chooses tonight's 3 from the shortlist and writes the
// reasons (see /api/tonight in server.js).
//
// Every function takes a context the app sends:
//   { inventory: [{ id, name, canonical, urgency, highRisk }],   only food the person has and can use
//     prefs: { cuisines, dislikes, allergies, skill, time },
//     tasteAnswers: [{ dish, cuisine, answer: "yes"|"no" }],
//     minutesTonight, exclude: [recipe ids already saved, rejected or on screen],
//     liked: { recipeIds: [], cuisines: [] }, disliked: { recipeIds: [], ingredients: [] } }   (from ratings)
await import("../public/lib/ingredients.js");
await import("../public/lib/food.js");
const F = globalThis.FFFood;

const URGENCY = { urgent: 3, soon: 2, week: 1, long: 0 };
// Specific cuisines count toward the broader one people pick in the quiz, and the other way round
const FAMILY = { Chinese: "Asian", Japanese: "Asian", Korean: "Asian", Thai: "Asian", Vietnamese: "Asian", Malaysian: "Asian",
  Greek: "Mediterranean", Spanish: "Mediterranean", Italian: "Mediterranean", "Middle Eastern": "Mediterranean" };
const NOT_DINNER = { Dessert: 6, Breakfast: 3, Side: 2.5, Starter: 2 };
// What suits each time of day (negative = pushed down, positive = brought up), by recipe category
const BY_MEAL = {
  breakfast: { Breakfast: -3, Dessert: 4, Side: 1, Starter: 1.5, Beef: 1.5, Pork: 1, Lamb: 1.5, Goat: 1.5, Seafood: 1 },
  lunch: { Dessert: 6, Breakfast: 1.5, Side: 1.5, Starter: 1 },
  afternoon: NOT_DINNER,
  dinner: NOT_DINNER,
  late: { Dessert: 2, Breakfast: 1, Side: 0.5, Starter: 0 },
};

export function likesCuisine(prefs, cuisine) {
  if (!cuisine) return false;
  return (prefs.cuisines || []).some((c) => F.cuisineCovers(c, cuisine) || FAMILY[cuisine] === c || FAMILY[c] === cuisine);
}

/* ------------------------------ matching ------------------------------ */

// Every recipe's food names are worked out again from the ingredient's own name with today's rules
// (lib/ingredients.js), not taken from the canonical saved at import: a fix to the rules ("egg noodles"
// aren't eggs) reaches every recipe at once. Kept per ingredient, so the catalog is only worked out once.
const STD = new WeakMap();
function known(ing) {
  let k = STD.get(ing);
  if (!k) {
    const name = ing.name || ing.canonical || "";
    k = { std: F.standardName(name) || ing.canonical || "", pantry: F.isPantryStaple(name) };
    STD.set(ing, k);
  }
  return k;
}
export const stdOf = (ing) => known(ing).std;
export const pantryOf = (ing) => known(ing).pantry;

// Which of the person's items each ingredient uses, and what they'd still need to buy.
//   1. the same food, or one the ingredient accepts ("cheese" ← cheddar)            → Have it
//   2. a confirmed substitute from their kitchen ("shallots" ← red onion)            → Have it, "Use your red onion"
//   3. a confirmed substitute that's a pantry staple ("sherry vinegar" ← red wine vinegar) → Pantry, "Use red wine vinegar"
// Substitutes with a `when` (only right in some dishes) are never assumed: they're offered as swaps.
export function matchRecipe(recipe, inventory) {
  const used = new Map();
  let subs = 0;
  const pick = (items) => items.sort((a, b) => (URGENCY[b.urgency] ?? 1) - (URGENCY[a.urgency] ?? 1))[0];
  const ingredients = recipe.ingredients.map((ing) => {
    const std = stdOf(ing);
    const pantry = pantryOf(ing);
    const out = { ...ing, canonical: std, pantry, invId: null };
    const item = inventory.find((it) => F.covers(std, it._std));
    if (item) {
      used.set(item.id, item);
      return { ...out, invId: item.id };
    }
    if (pantry) return out;
    const confirmed = F.substitutesFor(std).filter((x) => !x.when);
    const subItem = pick(inventory.filter((it) => confirmed.some((x) => F.sameStandard(F.standardName(x.use), it._std))));
    if (subItem) {
      used.set(subItem.id, subItem);
      subs++;
      const note = confirmed.find((x) => F.sameStandard(F.standardName(x.use), subItem._std)).note;
      return { ...out, invId: subItem.id, subWith: subItem.name, subNote: note };
    }
    const staple = confirmed.find((x) => F.isPantryStaple(x.use));
    if (staple) return { ...out, pantry: true, subWith: staple.use, subNote: staple.note };
    return out;
  });
  const toBuy = ingredients.filter((i) => !i.pantry && !i.invId);
  const needed = ingredients.filter((i) => !pantryOf(i));
  return {
    ingredients,
    uses: [...used.values()],
    toBuy,
    subs,
    coverage: needed.length ? (needed.length - toBuy.length) / needed.length : 1,
  };
}

// Groceries are matched by their own name with today's rules, like recipes. A ready-made dish
// ("Sushi rolls") is its own food, never a canonical saved under older rules ("bread"); the saved
// canonical is only used when there's no name.
export function prepareInventory(inventory) {
  return (inventory || []).filter((i) => i && (i.name || i.canonical)).map((i) => ({ ...i, name: i.name || i.canonical, _std: F.standardName(i.name || i.canonical) }));
}

/* ------------------------------ rules ------------------------------ */

// Never shown: anything with an allergen or disliked ingredient. The recipe name is checked too
// ("Peanut noodles"), on top of every ingredient. blockReason says why, for search to explain it.
export function blockReason(recipe, ctx) {
  const prefs = ctx.prefs || {};
  const pool = [...recipe.ingredients, { name: recipe.name, allergens: recipe.allergens || [] }];
  const allergy = (prefs.allergies || []).find((a) => F.allergyHits(a, pool));
  if (allergy) return `contains ${allergy}, which is in your allergies`;
  const diet = (prefs.diets || []).find((d) => F.dietBlocks(d, recipe));       // vegetarian, halal, gluten-free...
  if (diet) return `isn't ${diet.toLowerCase()}`;
  const dislikes = (prefs.dislikes || []).filter((d) => d !== "No dislikes");
  const dislike = dislikes.find((d) => (recipe.dislike_tags || []).includes(d) || F.dislikeHits(d, pool));   // built-in or typed in
  if (dislike) return `has ${dislike.toLowerCase()}, which you don't like`;
  const bad = (ctx.disliked?.ingredients || []).find((b) => recipe.ingredients.some((i) => F.sameFood(i.name || i.canonical, b)));
  if (bad) return `has ${String(bad).toLowerCase()}, which you've skipped before`;
  return null;
}
export const allowed = (recipe, ctx) => !blockReason(recipe, ctx);

export function score(recipe, match, ctx, { forTonight = true } = {}) {
  const prefs = ctx.prefs || {};
  let s = match.uses.reduce((sum, item) => sum + (URGENCY[item.urgency] ?? 1), 0);   // use what's going off first
  s += match.coverage * 3;                                                           // have most of it already
  s -= 1.5 * Math.min(match.toBuy.length, 6);                                        // each thing to buy costs
  s -= 0.5 * (match.subs || 0);                                                      // a confirmed substitute is fine, the real thing is better
  if (likesCuisine(prefs, recipe.cuisine)) s += 1.5;
  for (const t of ctx.tasteAnswers || []) {
    if (!t.cuisine || !(t.cuisine === recipe.cuisine || FAMILY[recipe.cuisine] === t.cuisine)) continue;
    s += t.answer === "yes" ? 0.5 : t.answer === "no" ? -0.5 : 0;
  }
  const minutes = Number(ctx.minutesTonight) || 0;
  if (minutes && recipe.minutes > minutes) s -= 3 + Math.min(3, (recipe.minutes - minutes) / 20);
  if ((prefs.diets || []).includes("Low-carb")) s -= 4 * F.carbShare(recipe);       // a preference, not a ban
  if (prefs.skill === "Beginner") s += { Easy: 0.5, Medium: 0, Hard: -1.5 }[recipe.difficulty] || 0;
  if (forTonight) {
    s -= (BY_MEAL[ctx.meal] || NOT_DINNER)[recipe.category] || 0;            // breakfast in the morning, a main at dinner
    if ((recipe.tags || []).includes("Plan ahead")) s -= 3;
    if (ctx.meal === "late" && recipe.minutes > 25) s -= 2;                    // late at night: something quick
  }
  // What they've told us by cooking, rating and skipping (lib/learn.js)
  const L = ctx.learned || {};
  if ((ctx.liked?.recipeIds || []).includes(recipe.id)) s += 1;
  if ((ctx.liked?.cuisines || []).includes(recipe.cuisine)) s += 0.75;
  if ((ctx.disliked?.recipeIds || []).includes(recipe.id)) s -= 4;
  if ((ctx.disliked?.cuisines || []).includes(recipe.cuisine)) s -= 1;
  if ((L.favourites || []).includes(recipe.id)) s += 1.5;                                  // "Make again"
  if (L.quicker) s -= L.quicker * Math.min(2, (Number(recipe.minutes) || 0) / 30);           // "Too long", "Took longer"
  if (L.easier) s -= L.easier * ({ Hard: 1.5, Medium: 0.5 }[recipe.difficulty] || 0);       // "Too hard"
  if (L.moodSkips && recipe.cuisine) s -= 0.5 * Math.min(2, L.moodSkips[recipe.cuisine] || 0);   // "Not in the mood", recent
  const avoid = L.softAvoid || [];
  if (avoid.length) s -= recipe.ingredients.filter((i) => avoid.some((a) => F.sameFood(i.name || i.canonical, a))).length;   // often swapped out
  // Everyone's outcomes help people with little history of their own (Assignment #2)
  const g = ctx.global?.[recipe.id];
  if (g && (L.signals || 0) < 10) s += 0.5 * (g.cookScore || 0);
  // "For you" from cooks with similar taste (lib/taste.js): a 5 adds about 2, a 2 takes off about 2
  const mine = ctx.forYou ? ctx.forYou(recipe) : null;
  if (mine && mine.basis !== "you") s += (mine.rating - 3.5) * 1.3;
  return s;
}

/* ------------------------------ reasons (when the AI isn't writing them) ------------------------------ */

const lowerFirst = (t) => (t ? t[0].toLowerCase() + t.slice(1) : t);
const lower = (t) => String(t || "").toLowerCase();
function listOf(names) {
  if (names.length <= 1) return names.join("");
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

// Worded so it reads right for one item or several, singular or plural ("tomatoes", "spinach")
export function reasonFor(match) {
  const items = [...match.uses].sort((a, b) => (URGENCY[b.urgency] ?? 1) - (URGENCY[a.urgency] ?? 1));
  if (!items.length) return match.toBuy.length ? `You'd need to buy ${listOf(match.toBuy.slice(0, 3).map((i) => lower(i.name)))}` : "Uses pantry staples";
  const soon = items.some((i) => i.urgency === "urgent" || i.urgency === "soon");
  const names = items.slice(0, 3).map((i) => lower(i.name));
  const head = soon ? `Uses the ${listOf(names)} first (going off soonest)` : `Uses your ${listOf(names)}`;
  const tail = match.toBuy.length === 0 ? ", nothing to buy" : match.toBuy.length <= 2 ? `; you'd need ${listOf(match.toBuy.map((i) => lower(i.name)))}` : "";
  return head + tail;
}

/* ------------------------------ what the app gets ------------------------------ */

const EMOJI = { Beef: "🥩", Chicken: "🍗", Seafood: "🐟", Pasta: "🍝", Vegetarian: "🥗", Vegan: "🥗", Dessert: "🍰", Breakfast: "🍳",
  Side: "🥗", Starter: "🥟", Lamb: "🍖", Pork: "🥓", Goat: "🍖", Miscellaneous: "🍲" };
const BG = { Beef: "#fde2d8", Chicken: "#fff1cf", Seafood: "#dcecf7", Pasta: "#fbe7c6", Dessert: "#f7e1ef", Breakfast: "#fdf0d0", Lamb: "#f5ddd3", Pork: "#fbe0dc" };

// The shape app.js already uses for a recipe, with `invId` set for this person's items
export function forApp(recipe, match, reason, predictedRating = null) {
  return {
    id: recipe.id,
    name: recipe.name,
    emoji: EMOJI[recipe.category] || "🍲",
    bg: BG[recipe.category] || "#e7f2e3",
    image: recipe.image_url || null,
    cuisine: recipe.cuisine || recipe.category || "",
    category: recipe.category || "",
    minutes: recipe.minutes,
    difficulty: recipe.difficulty,
    stepCount: (recipe.steps || []).length,
    servings: recipe.servings || null,
    predictedRating,
    tags: recipe.tags || [],
    dislikeTags: recipe.dislike_tags || [],
    allergens: recipe.allergens || [],
    reason,
    ingredients: match.ingredients.map((i) => ({ key: i.key, name: i.name, qty: i.qty, canonical: i.canonical, invId: i.invId, pantry: !!i.pantry, allergens: i.allergens || [],
      ...(i.subWith ? { subWith: i.subWith, subNote: i.subNote || "" } : {}) })),
    steps: recipe.steps || [],
    sourceUrl: recipe.source_url || null,
    videoUrl: recipe.video_url || null,
    credit: recipe.source === "themealdb" ? "TheMealDB" : null,
    community: recipe.community || null,    // a recipe a person added (lib/user-recipes.js): drives the badge in the app
  };
}

/* ------------------------------ ranking jobs ------------------------------ */

function evaluate(catalog, ctx, opts = {}) {
  const inventory = prepareInventory(ctx.inventory);
  const exclude = new Set(ctx.exclude || []);
  const out = [];
  for (const recipe of catalog) {
    if (exclude.has(recipe.id) || !allowed(recipe, ctx)) continue;
    const match = matchRecipe(recipe, inventory);
    out.push({ recipe, match, score: score(recipe, match, ctx, opts) });
  }
  return out.sort((a, b) => b.score - a.score);
}

const packed = (list) => ({
  results: list.map((e) => ({ recipeId: e.recipe.id, reason: e.reason || reasonFor(e.match) })),
  recipes: Object.fromEntries(list.map((e) => [e.recipe.id, forApp(e.recipe, e.match, e.reason || reasonFor(e.match))])),
});

// Uses a real ingredient they have, not just a pantry staple: chicken lollipops need the chicken,
// and having the garlic doesn't make them a match. All-pantry recipes count if they use anything they have.
export function usesKitchen(match) {
  const needed = match.ingredients.filter((i) => !i.pantry);
  return needed.length ? needed.some((i) => i.invId) : match.uses.length > 0;
}

// Tonight: recipes that use at least one real thing they have, best first. If too few do, the closest
// others (only pantry overlap, then nothing) so the screen is never empty.
export function shortlist(catalog, ctx, n = 25) {
  const all = evaluate(catalog, ctx);
  const using = all.filter((e) => usesKitchen(e.match));
  if (using.length >= Math.min(n, 3)) return using.slice(0, n);
  const pantryOnly = all.filter((e) => !usesKitchen(e.match) && e.match.uses.length > 0);
  const rest = all.filter((e) => !e.match.uses.length);
  return [...using, ...pantryOnly, ...rest].slice(0, n);
}

export const tonightFallback = (catalog, ctx) => packed(shortlist(catalog, ctx, 3));

// What the AI is told about each shortlisted recipe
export function forAI(list) {
  return list.map(({ recipe, match }) => ({
    id: recipe.id,
    name: recipe.name,
    cuisine: recipe.cuisine,
    category: recipe.category,
    minutes: recipe.minutes,
    difficulty: recipe.difficulty,
    steps: (recipe.steps || []).length,
    usesYourPerishables: match.uses.map((i) => i.name),
    wouldNeedToBuy: match.toBuy.map((i) => i.name),
    allergens: recipe.allergens || [],
    contains: recipe.dislike_tags || [],
  }));
}

const CHIP_CUISINES = { Asian: ["Chinese", "Japanese", "Korean", "Thai", "Vietnamese", "Asian"], Mediterranean: ["Greek", "Spanish", "Italian", "Mediterranean", "Middle Eastern"] };

export function search(catalog, ctx, query = "", chip = null, n = 8) {
  const words = String(query).toLowerCase().split(/\s+/).filter(Boolean);
  const matches = (recipe) => {
    if (chip) {
      const inChip = (recipe.tags || []).includes(chip) || recipe.cuisine === chip || recipe.category === chip || (CHIP_CUISINES[chip] || []).includes(recipe.cuisine);
      if (!inChip) return false;
    }
    if (!words.length) return true;
    const text = [recipe.name, recipe.cuisine, recipe.category, ...(recipe.tags || []), ...recipe.ingredients.map((i) => `${i.name} ${i.canonical}`)].join(" ").toLowerCase();
    return words.every((w) => text.includes(w));
  };
  // Searching by name finds recipes already saved or skipped too (only tonight's picks leave those out)
  const list = evaluate(catalog, { ...ctx, exclude: [] }, { forTonight: false }).filter(({ recipe }) => matches(recipe));
  // Recipes the search matched but the person's allergies, diet or dislikes hide: say so, never show them
  // as results. Their own recipes can still be opened from the note.
  const hidden = !words.length ? [] : catalog.filter((r) => matches(r)).map((r) => ({ r, why: blockReason(r, ctx) })).filter((x) => x.why)
    .sort((a, b) => !!(b.r.community && b.r.community.mine) - !!(a.r.community && a.r.community.mine)).slice(0, 3)
    .map(({ r, why }) => ({ id: r.id, name: r.name, why, mine: !!(r.community && r.community.mine) }));
  return { ...packed(list.slice(0, n)), hidden };
}

export function similar(catalog, ctx, recipeId, n = 5) {
  const base = catalog.find((r) => r.id === recipeId);
  if (!base) return packed([]);
  const baseFoods = new Set(base.ingredients.filter((i) => !pantryOf(i)).map(stdOf));
  const list = evaluate(catalog, { ...ctx, exclude: [...(ctx.exclude || []), recipeId] })
    .map((e) => {
      const shared = e.recipe.ingredients.filter((i) => !pantryOf(i) && baseFoods.has(stdOf(i))).length;
      const kin = (e.recipe.cuisine && e.recipe.cuisine === base.cuisine ? 2 : 0) + (e.recipe.category === base.category ? 2 : 0) + shared * 1.5;
      return { ...e, kin };
    })
    .filter((e) => e.kin >= 2)
    .sort((a, b) => b.kin * 2 + b.score - (a.kin * 2 + a.score))
    .slice(0, n)
    .map((e) => ({ ...e, reason: `Similar to ${base.name}. ${reasonFor(e.match)}` }));
  return packed(list);
}

// "Not quite right?" → one replacement that fixes the reason given, or the closest honest option
export function replacement(catalog, ctx, recipeId, prompt, ingKey) {
  const base = catalog.find((r) => r.id === recipeId);
  if (!base) return packed([]);
  const disliked = base.ingredients.find((i) => i.key === ingKey);
  const level = { Easy: 0, Medium: 1, Hard: 2 };
  const fixes = {
    "Too hard": (x) => (x.steps || []).length < (base.steps || []).length || level[x.difficulty] < level[base.difficulty],
    "Too long": (x) => x.minutes < base.minutes,
    "Not in the mood": (x) => x.cuisine !== base.cuisine && x.category !== base.category,
    "Don't like an ingredient": (x) => !disliked || !x.ingredients.some((i) => F.sameFood(i.name || i.canonical, disliked.canonical || disliked.name)),
  }[prompt] || (() => true);
  const ctx2 = { ...ctx, exclude: [...(ctx.exclude || []), recipeId] };
  if (prompt === "Don't like an ingredient" && disliked) ctx2.disliked = { ...(ctx.disliked || {}), ingredients: [...((ctx.disliked || {}).ingredients || []), disliked.canonical || disliked.name] };
  const pool = evaluate(catalog, ctx2).filter((e) => usesKitchen(e.match) || !(ctx.inventory || []).length);
  let pick = pool.find((e) => fixes(e.recipe));
  if (pick) {
    const x = pick.recipe;
    pick.reason = {
      "Too hard": `Easier: ${(x.steps || []).length} steps, ${x.minutes} minutes`,
      "Too long": `Quicker: ${x.minutes} minutes`,
      "Not in the mood": `Something different: ${x.cuisine || x.category}. ${reasonFor(pick.match)}`,
      "Don't like an ingredient": `No ${disliked ? lowerFirst(disliked.name) : "of that"}: ${lowerFirst(reasonFor(pick.match))}`,
    }[prompt] || reasonFor(pick.match);
    return packed([pick]);
  }
  // Nothing truly fixes it: say so honestly instead of pretending
  if (prompt === "Too hard" || prompt === "Too long") {
    const by = prompt === "Too hard" ? (e) => (e.recipe.steps || []).length : (e) => e.recipe.minutes;
    pick = [...pool].sort((a, b) => by(a) - by(b))[0];
    if (pick) {
      pick.reason = prompt === "Too hard" ? `Simplest option left: ${(pick.recipe.steps || []).length} steps` : `Quickest option left: ${pick.recipe.minutes} minutes`;
      return packed([pick]);
    }
  }
  return packed(pool.slice(0, 1));
}

export const next = (catalog, ctx) => packed(shortlist(catalog, ctx, 1).map((e) => ({ ...e, reason: `New pick: ${lowerFirst(reasonFor(e.match))}` })));

/* "Would you make these?": 8 real dishes to say Yes / No to, tailored to the setup answers. Never anything
   with their allergies, diets or dislikes. Mostly from the cuisines they picked (spread across them), plus a
   couple from elsewhere so we learn more than we were told. Main dishes only, simpler ones first. */
const NOT_MAIN = new Set(["Dessert", "Side", "Starter", "Breakfast"]);
export function tasteExamples(catalog, ctx, n = 8) {
  const prefs = ctx.prefs || {};
  const ok = catalog.filter((r) => r.image_url && !NOT_MAIN.has(r.category) && allowed(r, ctx));
  const picked = (prefs.cuisines || []).length > 0;
  const liked = ok.filter((r) => likesCuisine(prefs, r.cuisine));
  const other = ok.filter((r) => !likesCuisine(prefs, r.cuisine));
  const spread = (pool, k) => {
    const groups = new Map();
    for (const r of [...pool].sort((a, b) => a.ingredients.length - b.ingredients.length || a.name.localeCompare(b.name))) {
      const key = r.cuisine || r.category || "Other";
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(r);
    }
    const lists = [...groups.values()], out = [];
    for (let i = 0; out.length < k && lists.some((l) => l.length > i); i++) for (const l of lists) if (l[i] && out.length < k) out.push(l[i]);
    return out;
  };
  const nLiked = picked ? Math.min(n - 2, liked.length) : 0;
  const chosen = [...spread(liked, nLiked), ...spread(other, n - nLiked)];
  return packed(chosen.map((recipe) => ({ recipe, match: matchRecipe(recipe, []), reason: likesCuisine(prefs, recipe.cuisine) ? "From a cuisine you picked" : "Something different" })));
}

export function byIds(catalog, ctx, ids) {
  const inventory = prepareInventory(ctx.inventory);
  const want = new Set(ids || []);
  return packed(catalog.filter((r) => want.has(r.id)).map((recipe) => ({ recipe, match: matchRecipe(recipe, inventory) })));
}
