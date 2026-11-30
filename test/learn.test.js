import { test } from "node:test";
import assert from "node:assert/strict";
import { learnProfile, adjustShelfLife, learnedForAI, predictRating, earlyRating, globalStats, parseReason, swappedOut } from "../lib/learn.js";
import * as rank from "../lib/rank.js";

const NOW = Date.parse("2026-11-28T18:00:00Z");
const catalog = [
  { id: "a", name: "Chicken curry", cuisine: "Indian", minutes: 60, difficulty: "Hard", category: "Chicken", ingredients: [{ name: "chicken" }, { name: "cilantro" }] },
  { id: "b", name: "Tomato pasta", cuisine: "Italian", minutes: 20, difficulty: "Easy", category: "Pasta", ingredients: [{ name: "tomatoes" }, { name: "spaghetti" }] },
  { id: "c", name: "Fish tacos", cuisine: "Mexican", minutes: 25, difficulty: "Medium", category: "Seafood", ingredients: [{ name: "white fish" }, { name: "cabbage" }] },
];

test("reasons and swaps are read back from how the app stores them", () => {
  assert.deepEqual(parseReason("Don't like an ingredient: Cilantro"), { prompt: "Don't like an ingredient", detail: "Cilantro" });
  assert.deepEqual(parseReason("Too long"), { prompt: "Too long", detail: "" });
  assert.equal(swappedOut("spinach → kale"), "spinach");
  assert.equal(swappedOut("left out feta"), "feta");
});

test("ratings, Make again, Took longer and rejection reasons all become signals", () => {
  const L = learnProfile({
    now: NOW, catalog,
    meals: [
      { recipe_id: "b", rating: 5, follow_up: { recipe: ["Make again"] }, swaps: ["spinach → kale"] },
      { recipe_id: "a", rating: 1, follow_up: { recipe: ["Took longer"] }, swaps: ["spinach → kale"] },
      { recipe_id: "a", rating: 2 },
    ],
    marks: [
      { recipe_id: "c", reason: "Too long", created_at: "2026-11-27T00:00:00Z" },
      { recipe_id: "a", reason: "Too hard", created_at: "2026-11-27T00:00:00Z" },
      { recipe_id: "c", reason: "Not in the mood", created_at: "2026-11-25T00:00:00Z" },
      { recipe_id: "b", reason: "Not in the mood", created_at: "2026-10-01T00:00:00Z" },   // too old to count
      { recipe_id: "a", reason: "Don't like an ingredient: Cilantro", created_at: "2026-11-20T00:00:00Z" },
    ],
  });
  assert.deepEqual(L.favourites, ["b"]);
  assert.deepEqual(L.liked.cuisines, ["Italian"]);
  assert.deepEqual(L.disliked.cuisines, ["Indian"]);
  assert.deepEqual(L.disliked.ingredients, ["cilantro"]);
  assert.ok(L.quicker > 0.6 && L.quicker <= 1);        // one "Too long" + one "Took longer"
  assert.ok(L.easier > 0.3);
  assert.deepEqual(L.moodSkips, { Mexican: 1 });
  assert.deepEqual(L.softAvoid, ["spinach"]);
  assert.deepEqual(L.triedRecipeIds.sort(), ["a", "b"]);
});

test("what's learned changes the ranking: favourites up, disliked ingredients out, quicker preferred", () => {
  const base = { inventory: [], prefs: {}, minutesTonight: 0 };
  const learned = learnProfile({
    now: NOW, catalog,
    meals: [{ recipe_id: "b", rating: 5, follow_up: { recipe: ["Make again"] } }],
    marks: [{ recipe_id: "a", reason: "Don't like an ingredient: Cilantro", created_at: "2026-11-27T00:00:00Z" },
      { recipe_id: "c", reason: "Too long", created_at: "2026-11-27T00:00:00Z" }, { recipe_id: "c", reason: "Too long", created_at: "2026-11-27T00:00:00Z" }],
  });
  const ctx = { ...base, learned, liked: learned.liked, disliked: learned.disliked };
  const plain = rank.search(catalog, base).results.map((e) => e.recipeId);
  const taught = rank.search(catalog, ctx).results.map((e) => e.recipeId);
  assert.ok(plain.includes("a"), "curry is shown before anything is learned");
  assert.ok(!taught.includes("a"), "a disliked ingredient is never suggested again");
  assert.equal(taught[0], "b", "the Make again recipe comes first");
});

test("shelf life shortens when this person's food went bad sooner, never lengthens risky food", () => {
  const L = learnProfile({
    now: NOW, catalog,
    items: [
      { name: "Baby spinach", purchased_on: "2026-11-01", ended_at: "2026-11-04T10:00:00Z", status: "spoiled" },
      { name: "Baby spinach", purchased_on: "2026-11-10", ended_at: "2026-11-13T10:00:00Z", status: "spoiled" },
      { name: "Chicken thighs", purchased_on: "2026-11-01", ended_at: "2026-11-06T10:00:00Z", status: "used" },
      { name: "Carrots", purchased_on: "2026-10-01", ended_at: "2026-10-30T10:00:00Z", status: "used" },
    ],
  });
  const spinach = adjustShelfLife({ minDays: 5, maxDays: 7, name: "spinach" }, L.shelfLife);
  assert.equal(spinach.learned, true);
  assert.ok(spinach.maxDays < 7 && spinach.maxDays >= 2, `spinach max became ${spinach.maxDays}`);
  assert.ok(spinach.minDays <= spinach.maxDays);
  const chicken = adjustShelfLife({ minDays: 1, maxDays: 2, name: "chicken thighs", highRisk: true }, L.shelfLife);
  assert.equal(chicken.maxDays, 2, "high-risk food is never stretched");
  const carrots = adjustShelfLife({ minDays: 14, maxDays: 21, name: "carrots" }, L.shelfLife);
  assert.ok(carrots.maxDays > 21 && carrots.maxDays <= 26, "low-risk food that always lasted gets a little longer, capped at +25%");
  assert.equal(adjustShelfLife({ minDays: 3, maxDays: 5, name: "milk" }, L.shelfLife).learned, false);
});

test("the AI gets a short summary, and new people get everyone's outcomes as a head start", () => {
  const L = learnProfile({ now: NOW, catalog, meals: [{ recipe_id: "b", rating: 5, follow_up: { recipe: ["Make again"] } }] });
  assert.deepEqual(learnedForAI(L), { makeAgainRecipeIds: ["b"], cuisinesRatedHighly: ["Italian"] });
  assert.equal(learnedForAI(learnProfile({})), null);
  const g = globalStats([{ recipe_id: "c", rating: 5 }, { recipe_id: "c", rating: 4 }, { recipe_id: "c", rating: null }, { recipe_id: "a", rating: 1 }]);
  assert.equal(g.c.cooks, 3);
  assert.equal(g.c.avgRating, 4.5);
  assert.ok(g.c.cookScore > g.a.cookScore);
  assert.equal(predictRating({ id: "c", cuisine: "Mexican" }, {}, g), 4.5);
  assert.equal(predictRating({ id: "b", cuisine: "Italian" }, L, g), 5);
  assert.equal(predictRating({ id: "z", cuisine: "Thai" }, L, g), null);
});

test("early rating: setup answers only, between 2.5 and 4.5", () => {
  assert.equal(earlyRating({ cuisine: "Thai" }, {}, []), 3.5);
  assert.equal(earlyRating({ cuisine: "Mexican" }, { cuisines: ["Mexican"] }, [{ cuisine: "Mexican", answer: "yes" }]), 4.5);
  assert.equal(earlyRating({ cuisine: "American" }, {}, [{ cuisine: "American", answer: "no" }]), 3);
  assert.equal(earlyRating({}, {}, []), null);
});
