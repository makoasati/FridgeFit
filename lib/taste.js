// Ratings people see on recipes: what the community thinks, and a "For you" score from people with
// tastes like yours. Replaces the day-one "Early estimate", which was a guess from setup answers only.
//
//   Community  "★ 4.4 · 18 ratings": every cook's latest rating of the recipe, averaged.
//   For you    "For you ★ 4.7, cooks with your taste loved it": a weighted average of the ratings that
//              your taste neighbours gave the recipe, blended with how you rate its cuisine. Shown only
//              when there's something real to base it on.
//
// Taste neighbours: cooks whose ratings agree with yours on recipes you've both rated. Until you've
// rated enough for that, cooks who picked the same cuisines in setup stand in (a weaker signal).
// Pure functions (tested in test/taste.test.js); server.js loads the meals and profiles they use.

const round1 = (x) => Math.round(x * 10) / 10;

/* meals (newest first: { user_id, recipe_id, rating }) → Map user → Map recipe → their latest rating */
export function latestRatings(meals) {
  const byUser = new Map();
  for (const m of meals || []) {
    if (!m || !m.user_id || !m.recipe_id || !Number.isInteger(m.rating)) continue;
    const mine = byUser.get(m.user_id) || byUser.set(m.user_id, new Map()).get(m.user_id);
    if (!mine.has(m.recipe_id)) mine.set(m.recipe_id, m.rating);
  }
  return byUser;
}

/* Everyone's ratings per recipe: { recipeId: { avg, count } } */
export function communityRatings(byUser) {
  const sums = {};
  for (const ratings of byUser.values()) for (const [id, r] of ratings) {
    const s = (sums[id] ||= { total: 0, count: 0 });
    s.total += r;
    s.count += 1;
  }
  return Object.fromEntries(Object.entries(sums).map(([id, s]) => [id, { avg: round1(s.total / s.count), count: s.count }]));
}

const MIN_SHARED = 2;          // recipes both rated before two cooks' ratings say anything
const MIN_AGREEMENT = 0.6;     // 1 = always rate the same, 0 = always 4 stars apart
const NEIGHBOURS = 20;

/* The cooks whose taste is most like the viewer's, with a weight each.
   prefsByUser: Map user → { cuisines: [...], diets: [...] } (setup answers), used until ratings say more. */
export function tasteNeighbours(viewerId, byUser, prefsByUser = new Map(), viewerPrefs = null) {
  const mine = byUser.get(viewerId) || new Map();
  const out = [];
  for (const [userId, theirs] of byUser) {
    if (userId === viewerId) continue;
    let n = 0;
    let diff = 0;
    for (const [id, r] of mine) if (theirs.has(id)) { n++; diff += Math.abs(r - theirs.get(id)); }
    if (n < MIN_SHARED) continue;
    const agreement = 1 - diff / n / 4;
    if (agreement < MIN_AGREEMENT) continue;
    out.push({ userId, weight: agreement * agreement * (n / (n + 2)), how: "ratings" });
  }
  // Not enough rating overlap yet: cooks who picked the same cuisines (and eat the same way)
  if (out.length < 3) {
    const prefs = viewerPrefs || prefsByUser.get(viewerId) || {};
    const myCuisines = new Set(prefs.cuisines || []);
    const myDiets = new Set(prefs.diets || []);
    if (myCuisines.size) {
      for (const [userId, p] of prefsByUser) {
        if (userId === viewerId || out.some((o) => o.userId === userId) || !byUser.has(userId)) continue;
        const theirs = new Set(p.cuisines || []);
        const shared = [...myCuisines].filter((c) => theirs.has(c)).length;
        const jaccard = shared / new Set([...myCuisines, ...theirs]).size;
        if (jaccard < 0.25) continue;
        const sameDiet = [...myDiets].every((d) => (p.diets || []).includes(d)) ? 1 : 0.6;
        out.push({ userId, weight: 0.5 * jaccard * sameDiet, how: "cuisines" });
      }
    }
  }
  return out.sort((a, b) => b.weight - a.weight).slice(0, NEIGHBOURS);
}

/* "For you" for one recipe, or null when there's nothing real to go on.
   cuisineAverages: the viewer's own average rating per cuisine (lib/learn.js), with counts. */
export function forYou(recipe, { viewerId, byUser, neighbours, cuisineCounts = {}, prefs = {}, covers = (pick, cuisine) => pick === cuisine }) {
  const mine = byUser.get(viewerId);
  if (mine && mine.has(recipe.id)) return { rating: mine.get(recipe.id), reason: "You rated it", basis: "you" };
  let w = 0;
  let total = 0;
  let n = 0;
  let viaRatings = 0;
  for (const nb of neighbours || []) {
    const r = byUser.get(nb.userId)?.get(recipe.id);
    if (r == null) continue;
    w += nb.weight;
    total += nb.weight * r;
    n++;
    if (nb.how === "ratings") viaRatings++;
  }
  const fromCooks = n >= 2 && w > 0 ? total / w : null;
  const c = recipe.cuisine && cuisineCounts[recipe.cuisine];
  const fromCuisine = c && c.count >= 2 ? c.avg : null;
  if (fromCooks == null && fromCuisine == null) return null;
  const rating = round1(fromCooks != null && fromCuisine != null ? 0.7 * fromCooks + 0.3 * fromCuisine : fromCooks ?? fromCuisine);
  let reason;
  if (fromCooks != null) {
    const liked = fromCooks >= 4 ? "loved it" : fromCooks >= 3 ? "liked it" : "weren't keen";
    // The setup pick that covers this recipe's cuisine ("Indian" covers the catalog's "India")
    const pick = recipe.cuisine && (prefs.cuisines || []).find((x) => covers(x, recipe.cuisine));
    reason = viaRatings >= n / 2 ? `Cooks with your taste ${liked}`
      : pick ? `Cooks who also like ${pick} food ${liked}`
      : `Cooks who like what you like ${liked}`;
  } else {
    reason = `You rate ${recipe.cuisine} dishes ${round1(fromCuisine)} on average`;
  }
  return { rating, reason, basis: fromCooks != null ? "cooks" : "cuisine", cooks: n };
}

/* The viewer's own average per cuisine, with how many ratings it's from */
export function cuisineCounts(viewerRatings, cuisineOf) {
  const per = {};
  for (const [id, r] of viewerRatings || []) {
    const c = cuisineOf(id);
    if (!c) continue;
    (per[c] ||= { total: 0, count: 0 }).total += r;
    per[c].count += 1;
  }
  return Object.fromEntries(Object.entries(per).map(([c, s]) => [c, { avg: round1(s.total / s.count), count: s.count }]));
}
