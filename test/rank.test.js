import { test } from "node:test";
import assert from "node:assert/strict";
import { matchRecipe, prepareInventory, allowed, shortlist, search, similar, replacement, reasonFor, forApp, byIds, tonightFallback } from "../lib/rank.js";

const ing = (name, canonical, extra = {}) => ({ key: canonical.replace(/\s+/g, "-"), name, qty: "1", canonical, pantry: false, allergens: [], ...extra });
const pantry = (name, canonical) => ing(name, canonical, { pantry: true });

const CATALOG = [
  { id: "omelet", name: "Spinach & Feta Omelet", cuisine: "Greek", category: "Breakfast", minutes: 15, difficulty: "Easy", tags: [], allergens: ["Dairy", "Eggs"], dislike_tags: [],
    ingredients: [ing("Eggs", "eggs", { allergens: ["Eggs"] }), ing("Baby Spinach", "spinach"), ing("Feta", "feta", { allergens: ["Dairy"] }), pantry("Olive Oil", "olive oil")], steps: ["a", "b", "c"] },
  { id: "chickenRice", name: "Lemon Chicken Rice", cuisine: "Greek", category: "Chicken", minutes: 35, difficulty: "Medium", tags: [], allergens: [], dislike_tags: [],
    ingredients: [ing("Chicken Thighs", "chicken"), ing("Spinach", "spinach"), ing("Lemon", "lemon"), pantry("Rice", "rice")], steps: ["a", "b", "c", "d", "e", "f"] },
  { id: "mushroomPasta", name: "Mushroom Pasta", cuisine: "Italian", category: "Pasta", minutes: 25, difficulty: "Easy", tags: [], allergens: ["Gluten", "Dairy"], dislike_tags: ["Mushrooms"],
    ingredients: [ing("Mushrooms", "mushroom"), ing("Spaghetti", "pasta", { allergens: ["Gluten"] }), ing("Cream", "cream", { allergens: ["Dairy"] })], steps: ["a", "b", "c"] },
  { id: "satay", name: "Peanut Chicken Satay", cuisine: "Thai", category: "Chicken", minutes: 30, difficulty: "Medium", tags: ["Spicy"], allergens: ["Peanuts"], dislike_tags: [],
    ingredients: [ing("Chicken Breast", "chicken"), ing("Peanut Butter", "peanut butter", { allergens: ["Peanuts"] }), pantry("Soy Sauce", "soy sauce")], steps: ["a", "b", "c", "d"] },
  { id: "cake", name: "Chocolate Cake", cuisine: "American", category: "Dessert", minutes: 60, difficulty: "Medium", tags: [], allergens: ["Eggs", "Gluten", "Dairy"], dislike_tags: [],
    ingredients: [ing("Eggs", "eggs", { allergens: ["Eggs"] }), ing("Butter", "butter", { allergens: ["Dairy"] }), pantry("Flour", "flour")], steps: ["a", "b", "c", "d", "e"] },
  { id: "stew", name: "Slow Beef Stew", cuisine: "British", category: "Beef", minutes: 180, difficulty: "Hard", tags: ["Plan ahead"], allergens: [], dislike_tags: [],
    ingredients: [ing("Beef Brisket", "beef"), ing("Carrots", "carrot"), pantry("Onion", "onion")], steps: ["a", "b", "c", "d", "e", "f", "g", "h", "i", "j", "k"] },
  { id: "spinachSoup", name: "Quick Spinach Soup", cuisine: "British", category: "Starter", minutes: 20, difficulty: "Easy", tags: [], allergens: [], dislike_tags: [],
    ingredients: [ing("Spinach", "spinach"), pantry("Vegetable Stock", "vegetable stock"), pantry("Onion", "onion")], steps: ["a", "b"] },
];

const INVENTORY = [
  { id: "item-spinach", name: "Baby spinach", canonical: "spinach", urgency: "urgent" },
  { id: "item-chicken", name: "Chicken thighs", canonical: "chicken", urgency: "soon" },
  { id: "item-eggs", name: "Eggs", canonical: "eggs", urgency: "long" },
  { id: "item-feta", name: "Feta cheese", canonical: "feta", urgency: "week" },
];
const ctx = (extra = {}) => ({ inventory: INVENTORY, prefs: { allergies: ["No allergies"], dislikes: [], cuisines: [] }, tasteAnswers: [], minutesTonight: 30, exclude: [], ...extra });

test("matching maps each ingredient to the person's item, and lists what to buy", () => {
  const m = matchRecipe(CATALOG[1], prepareInventory(INVENTORY));
  assert.equal(m.ingredients.find((i) => i.canonical === "chicken").invId, "item-chicken");
  assert.equal(m.ingredients.find((i) => i.canonical === "spinach").invId, "item-spinach");
  assert.deepEqual(m.toBuy.map((i) => i.canonical), ["lemon"]);        // rice is a pantry staple
  assert.equal(m.uses.length, 2);
});

test("raw receipt names without a canonical still match", () => {
  const m = matchRecipe(CATALOG[0], prepareInventory([{ id: "x", name: "ORG BABY SPINACH 5OZ", urgency: "urgent" }]));
  assert.equal(m.ingredients.find((i) => i.canonical === "spinach").invId, "x");
});

test("allergies remove recipes by tag, by ingredient name, and by the recipe's own name", () => {
  assert.equal(allowed(CATALOG[3], ctx({ prefs: { allergies: ["Peanuts"], dislikes: [] } })), false);
  assert.equal(allowed(CATALOG[0], ctx({ prefs: { allergies: ["Dairy"], dislikes: [] } })), false);
  assert.equal(allowed(CATALOG[1], ctx({ prefs: { allergies: ["Dairy"], dislikes: [] } })), true);
  const sneaky = { ...CATALOG[1], id: "s", name: "Kiwi Chicken", ingredients: CATALOG[1].ingredients };
  assert.equal(allowed(sneaky, ctx({ prefs: { allergies: ["Kiwi"], dislikes: [] } })), false);   // written-in allergy, in the name
});

test("dislikes remove recipes", () => {
  assert.equal(allowed(CATALOG[2], ctx({ prefs: { allergies: [], dislikes: ["Mushrooms"] } })), false);
  assert.equal(allowed(CATALOG[2], ctx({ prefs: { allergies: [], dislikes: ["No dislikes"] } })), true);
});

test("tonight's shortlist uses what's going off, fits the time, and skips desserts and plan-ahead dishes", () => {
  const list = shortlist(CATALOG, ctx(), 10).map((e) => e.recipe.id);
  assert.ok(list.indexOf("spinachSoup") < list.indexOf("cake") || !list.includes("cake"));
  assert.ok(list.slice(0, 3).every((id) => !["cake", "stew"].includes(id)), `top 3 was ${list.slice(0, 3)}`);
  assert.ok(list.slice(0, 3).some((id) => ["omelet", "chickenRice", "spinachSoup"].includes(id)));
  assert.ok(!list.includes("mushroomPasta"), "uses nothing they have, so it isn't on tonight's list while others are");
});

test("a dairy allergy never lets a dairy recipe onto the shortlist or the fallback", () => {
  const c = ctx({ prefs: { allergies: ["Dairy"], dislikes: [] } });
  const ids = shortlist(CATALOG, c, 10).map((e) => e.recipe.id);
  for (const bad of ["omelet", "mushroomPasta", "cake"]) assert.ok(!ids.includes(bad), bad);
  const fb = tonightFallback(CATALOG, c);
  assert.ok(fb.results.every((r) => !["omelet", "mushroomPasta", "cake"].includes(r.recipeId)));
});

test("excluded (saved or rejected) recipes don't come back", () => {
  const ids = shortlist(CATALOG, ctx({ exclude: ["omelet", "chickenRice"] }), 10).map((e) => e.recipe.id);
  assert.ok(!ids.includes("omelet") && !ids.includes("chickenRice"));
});

test("an empty fridge still returns the closest options instead of nothing", () => {
  const fb = tonightFallback(CATALOG, ctx({ inventory: [] }));
  assert.equal(fb.results.length, 3);
});

test("search matches words across name, cuisine and ingredients, and respects allergies", () => {
  assert.deepEqual(search(CATALOG, ctx(), "chicken").results.map((r) => r.recipeId).sort(), ["chickenRice", "satay"]);
  assert.deepEqual(search(CATALOG, ctx({ prefs: { allergies: ["Peanuts"], dislikes: [] } }), "chicken").results.map((r) => r.recipeId), ["chickenRice"]);
  assert.deepEqual(search(CATALOG, ctx(), "", "Spicy").results.map((r) => r.recipeId), ["satay"]);
  assert.ok(search(CATALOG, ctx(), "", "Mediterranean").results.some((r) => r.recipeId === "mushroomPasta"));   // Italian counts
});

test("replacement fixes the reason given, or says honestly it couldn't", () => {
  const quicker = replacement(CATALOG, ctx(), "chickenRice", "Too long");
  assert.ok(CATALOG.find((r) => r.id === quicker.results[0].recipeId).minutes < 35);
  assert.match(quicker.results[0].reason, /^Quicker: \d+ minutes/);
  const noSpinach = replacement(CATALOG, ctx(), "omelet", "Don't like an ingredient", "spinach");
  const pickedRecipe = CATALOG.find((r) => r.id === noSpinach.results[0].recipeId);
  assert.ok(!pickedRecipe.ingredients.some((i) => i.canonical === "spinach"), `picked ${pickedRecipe.id}`);
  const different = replacement(CATALOG, ctx(), "omelet", "Not in the mood");
  const d = CATALOG.find((r) => r.id === different.results[0].recipeId);
  assert.ok(d.cuisine !== "Greek" || d.category !== "Breakfast");
});

test("similar recipes share cuisine, category or ingredients", () => {
  const ids = similar(CATALOG, ctx(), "chickenRice").results.map((r) => r.recipeId);
  assert.ok(ids.includes("satay") || ids.includes("omelet"));
  assert.ok(!ids.includes("chickenRice"));
});

test("reasons name the food going off and what to buy", () => {
  const m = matchRecipe(CATALOG[1], prepareInventory(INVENTORY));
  assert.equal(reasonFor(m), "Uses the baby spinach and chicken thighs first (going off soonest); you'd need lemon");
  const m2 = matchRecipe(CATALOG[6], prepareInventory(INVENTORY));
  assert.equal(reasonFor(m2), "Uses the baby spinach first (going off soonest), nothing to buy");
});

test("recipes go to the app in the shape app.js uses, with this person's item ids", () => {
  const r = byIds(CATALOG, ctx(), ["chickenRice"]).recipes.chickenRice;
  assert.equal(r.stepCount, 6);
  assert.equal(r.ingredients.find((i) => i.key === "chicken").invId, "item-chicken");
  assert.equal(r.emoji, "🍗");
  assert.ok(Array.isArray(r.steps) && r.reason);
  const app = forApp(CATALOG[0], matchRecipe(CATALOG[0], []), "x");
  assert.equal(app.ingredients.every((i) => i.invId === null), true);
});

test("a typed-in dislike keeps recipes with that food out", async () => {
  const rank = await import("../lib/rank.js");
  const recipe = { id: "x", name: "Ratatouille", ingredients: [{ name: "aubergine" }, { name: "zucchini" }] };
  assert.equal(rank.allowed(recipe, { prefs: { dislikes: ["Zucchini"] } }), false);
  assert.equal(rank.allowed(recipe, { prefs: { dislikes: [] } }), true);
});

test("dietary needs filter the ranking, and low-carb leans away from carbs", async () => {
  const rank = await import("../lib/rank.js");
  const stew = { id: "s", name: "Beef stew", category: "Beef", ingredients: [{ name: "beef" }, { name: "carrots" }] };
  const pasta = { id: "p", name: "Tomato pasta", category: "Pasta", ingredients: [{ name: "spaghetti" }, { name: "tomatoes" }] };
  const salad = { id: "c", name: "Chickpea salad", category: "Vegetarian", ingredients: [{ name: "chickpeas" }, { name: "tomatoes" }] };
  assert.equal(rank.allowed(stew, { prefs: { diets: ["Vegetarian"] } }), false);
  assert.equal(rank.allowed(salad, { prefs: { diets: ["Vegetarian", "Halal"] } }), true);
  const ctx = (diets) => ({ prefs: { diets }, inventory: [] });
  const m = (r) => rank.matchRecipe(r, []);
  assert.ok(rank.score(pasta, m(pasta), ctx(["Low-carb"])) < rank.score(pasta, m(pasta), ctx([])));
  assert.equal(rank.score(salad, m(salad), ctx(["Low-carb"])), rank.score(salad, m(salad), ctx([])));
});

test("the time of day changes what comes first: breakfast dishes in the morning, mains at dinner", async () => {
  const rank = await import("../lib/rank.js");
  const pancakes = { id: "p", name: "Pancakes", category: "Breakfast", minutes: 20, ingredients: [{ name: "eggs" }, { name: "milk" }] };
  const stew = { id: "s", name: "Beef stew", category: "Beef", minutes: 20, ingredients: [{ name: "beef" }, { name: "carrots" }] };
  const cake = { id: "c", name: "Chocolate cake", category: "Dessert", minutes: 20, ingredients: [{ name: "eggs" }, { name: "cocoa" }] };
  const sc = (r, meal) => rank.score(r, rank.matchRecipe(r, []), { prefs: {}, meal, inventory: [] });
  assert.ok(sc(pancakes, "breakfast") > sc(stew, "breakfast"), "pancakes beat stew in the morning");
  assert.ok(sc(stew, "dinner") > sc(pancakes, "dinner"), "stew beats pancakes at dinner");
  assert.ok(sc(stew, "lunch") > sc(cake, "lunch"), "no cake for lunch");
  const longOne = { ...stew, id: "l", minutes: 60 };
  assert.ok(sc(longOne, "late") < sc(stew, "late"), "late at night, quicker wins");
});

test("grouped cuisine picks match the catalog's country names", async () => {
  const rank = await import("../lib/rank.js");
  const likes = (pick, cuisine) => rank.likesCuisine({ cuisines: [pick] }, cuisine);
  assert.equal(likes("East & Southeast Asian", "Thai"), true);
  assert.equal(likes("East & Southeast Asian", "Japanese"), true);
  assert.equal(likes("Middle Eastern", "Saudi Arabian"), true);
  assert.equal(likes("Indian", "India"), true);
  assert.equal(likes("French", "France"), true);
  assert.equal(likes("Latin American", "Argentina"), true);
  assert.equal(likes("Mexican", "Thai"), false);
  assert.equal(likes("Asian", "Chinese"), true, "older saved picks still work");
  assert.equal(likes("Peruvian", "Peruvian"), true, "typed-in cuisines match by name");
});

import { tasteExamples } from "../lib/rank.js";
test("taste examples: picked cuisines first, never allergens, plus something different", () => {
  const mk = (id, cuisine, ings, category = "Chicken") => ({ id, name: id, cuisine, category, image_url: "https://img/" + id, ingredients: ings.map((n) => ({ name: n })), steps: ["a"] });
  const catalog = [
    mk("tacos", "Mexican", ["chicken", "tortillas"]), mk("enchiladas", "Mexican", ["chicken", "cheese"]),
    mk("pad thai", "Thai", ["noodles", "peanuts", "egg"]), mk("green curry", "Thai", ["chicken", "coconut milk"]),
    mk("lasagne", "Italian", ["beef", "pasta"]), mk("risotto", "Italian", ["rice", "mushroom"]),
    mk("burger", "American", ["beef", "buns"]), mk("cake", "American", ["flour"], "Dessert"),
  ];
  const out = tasteExamples(catalog, { prefs: { cuisines: ["Mexican", "Thai"], allergies: ["Peanuts"] } }, 4);
  const names = out.results.map((r) => r.recipeId);
  assert.equal(names.length, 4);
  assert.ok(!names.includes("pad thai"), "peanut allergy");
  assert.ok(!names.includes("cake"), "main dishes only");
  assert.deepEqual(out.results.slice(0, 2).map((r) => out.recipes[r.recipeId].cuisine).sort(), ["Mexican", "Thai"], "spread across picked cuisines");
  assert.ok(names.filter((n) => ["tacos", "enchiladas", "green curry"].includes(n)).length === 2, "2 from picked cuisines, 2 others");
});

test("search says which matches allergies or dislikes hide, and finds saved recipes by name", () => {
  const out = search(CATALOG, ctx({ prefs: { allergies: ["Peanuts"], dislikes: [] } }), "chicken");
  assert.deepEqual(out.hidden, [{ id: "satay", name: "Peanut Chicken Satay", why: "contains Peanuts, which is in your allergies", mine: false }]);
  assert.ok(!out.results.some((r) => r.recipeId === "satay"), "a hidden match is never a result");
  const disliked = search(CATALOG, ctx({ prefs: { allergies: [], dislikes: ["Mushrooms"] } }), "pasta");
  assert.match(disliked.hidden[0].why, /mushrooms, which you don't like/);
  // Tonight leaves saved recipes out; searching for one by name still finds it
  assert.deepEqual(search(CATALOG, ctx({ exclude: ["spinachSoup"] }), "spinach soup").results.map((r) => r.recipeId), ["spinachSoup"]);
  assert.deepEqual(search(CATALOG, ctx(), "", "Spicy").hidden, [], "no note without search words");
});

test("a saved ready-made dish never matches the ingredient in its name, even with an old canonical", () => {
  const recipe = { id: "toast", name: "Tomato bread", ingredients: [{ name: "Crusty bread" }, { name: "Tomato" }] };
  const m = matchRecipe(recipe, prepareInventory([{ id: "s", name: "Sushi rolls", canonical: "bread", urgency: "urgent" }]));
  assert.equal(m.uses.length, 0);
});

test("recipes are matched with today's food rules, not the canonical saved at import", () => {
  // Imported when "egg noodles" read as eggs: eggs in the fridge must not cover them now
  const recipe = { id: "lomein", name: "Lo mein", ingredients: [ing("Egg Noodles", "eggs"), ing("Bok Choy", "bok choy")] };
  const m = matchRecipe(recipe, prepareInventory([{ id: "e", name: "Eggs", canonical: "eggs", urgency: "soon" }]));
  assert.equal(m.uses.length, 0);
  assert.equal(m.toBuy.length, 2);
});

test("a confirmed substitute from the kitchen counts as on hand, and says so", () => {
  const recipe = { id: "sauce", name: "Shallot sauce", ingredients: [ing("Shallots", "shallot"), ing("Sherry vinegar", "sherry vinegar"), ing("Cucumber", "cucumber")] };
  const m = matchRecipe(recipe, prepareInventory([{ id: "ro", name: "Red onions", canonical: "red onion", urgency: "soon" }]));
  const shallot = m.ingredients.find((i) => i.name === "Shallots");
  assert.equal(shallot.invId, "ro");
  assert.equal(shallot.subWith, "Red onions");
  assert.ok(shallot.subNote);
  // Sherry vinegar → red wine vinegar, a pantry staple
  const vinegar = m.ingredients.find((i) => i.name === "Sherry vinegar");
  assert.equal(vinegar.pantry, true);
  assert.equal(vinegar.subWith, "red wine vinegar");
  assert.deepEqual(m.toBuy.map((i) => i.name), ["Cucumber"]);
  assert.equal(m.subs, 1);
  // and the app gets it
  const app = forApp({ ...recipe, steps: [] }, m, "");
  assert.equal(app.ingredients.find((i) => i.name === "Shallots").subWith, "Red onions");
});

test("conditional substitutes are never assumed", () => {
  // Chicken stock for white wine only works in sauces, so it isn't used automatically
  const recipe = { id: "risotto", name: "Risotto", ingredients: [ing("White wine", "white wine")] };
  const m = matchRecipe(recipe, prepareInventory([{ id: "cs", name: "Chicken stock", canonical: "chicken stock", urgency: "week" }]));
  assert.equal(m.ingredients[0].invId, null);
  assert.equal(m.toBuy.length, 1);
});

test("the real ingredient beats a substitute, and a general one accepts a specific food", () => {
  const recipe = { id: "toastie", name: "Cheese toastie", ingredients: [ing("Cheese", "cheese"), ing("Shallot", "shallot")] };
  const m = matchRecipe(recipe, prepareInventory([
    { id: "ched", name: "Mature cheddar", urgency: "week" },
    { id: "on", name: "Onion", urgency: "long" },
    { id: "sh", name: "Shallots", urgency: "long" },
  ]));
  assert.equal(m.ingredients[0].invId, "ched");
  assert.equal(m.ingredients[0].subWith, undefined, "cheddar counts as cheese outright");
  assert.equal(m.ingredients[1].invId, "sh");
  assert.equal(m.subs, 0);
});

test("a recipe whose only real ingredient is missing isn't a match just because you have its pantry staples", () => {
  const lollipop = { id: "lollipop", name: "Chicken Lollipop", category: "Chicken", cuisine: "Chinese", minutes: 15, difficulty: "Medium", steps: ["a"], tags: [], allergens: [],
    ingredients: [ing("Chicken Wings", "chicken"), pantry("Garlic", "garlic"), pantry("Salt", "salt")] };
  const salad = (id, canonical) => ({ id, name: id, category: "Vegetarian", cuisine: "", minutes: 15, difficulty: "Easy", steps: ["a"], tags: [], allergens: [],
    ingredients: [ing(canonical, canonical), pantry("Garlic", "garlic")] });
  const catalog = [lollipop, salad("s1", "spinach"), salad("s2", "tomato"), salad("s3", "cucumber")];
  const inventory = [{ id: "g", name: "Garlic", canonical: "garlic", urgency: "urgent" }, { id: "sp", name: "Spinach", canonical: "spinach", urgency: "soon" },
    { id: "t", name: "Tomato", canonical: "tomato", urgency: "soon" }, { id: "c", name: "Cucumber", canonical: "cucumber", urgency: "soon" }];
  const ids = shortlist(catalog, ctx({ inventory }), 10).map((e) => e.recipe.id);
  assert.ok(!ids.includes("lollipop"), ids.join(","));
  assert.equal(ids.length, 3);
});
