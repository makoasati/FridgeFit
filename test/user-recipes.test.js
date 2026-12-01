import { test } from "node:test";
import assert from "node:assert/strict";
const R = await import("../lib/user-recipes.js");

test("ingredient lines split into amount and food", () => {
  assert.deepEqual(R.splitIngredientLine("2 cups rice"), { qty: "2 cups", name: "rice" });
  assert.deepEqual(R.splitIngredientLine("- 1/2 tsp of salt"), { qty: "1/2 tsp", name: "salt" });
  assert.deepEqual(R.splitIngredientLine("Fresh basil"), { qty: "", name: "Fresh basil" });
  assert.deepEqual(R.splitIngredientLine("1 onion, chopped"), { qty: "1", name: "onion, chopped" });
  assert.deepEqual(R.splitIngredientLine("Salt, to taste"), { qty: "to taste", name: "Salt" });
  assert.deepEqual(R.splitIngredientLine("1 can chickpeas"), { qty: "1 can", name: "chickpeas" });
  assert.deepEqual(R.splitIngredientLine("2 tins of chopped tomatoes"), { qty: "2 tins", name: "chopped tomatoes" });
  assert.deepEqual(R.splitIngredientLine("Black pepper to taste"), { qty: "to taste", name: "Black pepper" });
  assert.equal(R.splitIngredientLine("   "), null);
});

test("a saved recipe gets allergens, pantry flags and keys from the shared food rules", () => {
  const { recipe, error } = R.normalizeRecipe({
    name: "  Grandma's pesto pasta ", minutes: "20", difficulty: "Easy",
    ingredients: ["200 g spaghetti", "2 tbsp pesto", "Salt"], steps: ["1. Boil the pasta.", "Stir in the pesto."], shared: true,
  });
  assert.equal(error, undefined);
  assert.equal(recipe.name, "Grandma's pesto pasta");
  assert.deepEqual(recipe.steps, ["Boil the pasta.", "Stir in the pesto."]);
  assert.ok(recipe.allergens.includes("Gluten"), "spaghetti → gluten");
  assert.ok(recipe.allergens.includes("Tree nuts"), "pesto → tree nuts");
  assert.equal(recipe.ingredients.find((i) => i.name === "Salt").pantry, true);
  assert.ok(recipe.tags.includes("30 min"));
  assert.equal(recipe.shared, true);
  assert.equal(R.normalizeRecipe({ name: "x", ingredients: ["y"], steps: ["z"] }).recipe.difficulty, "Easy", "no difficulty picked: the catalog's rule decides");
  assert.equal(recipe.origin, "typed");
  assert.equal(recipe.source_url, null, "typed recipes have no source link");
});

test("a recipe without a name, ingredients or steps is refused with a plain reason", () => {
  assert.match(R.normalizeRecipe({ ingredients: ["x"], steps: ["y"] }).error, /name/);
  assert.match(R.normalizeRecipe({ name: "x", steps: ["y"] }).error, /ingredient/);
  assert.match(R.normalizeRecipe({ name: "x", ingredients: ["y"] }).error, /step/);
});

test("imported recipes keep a web link to where they came from, nothing else", () => {
  const ok = R.normalizeRecipe({ name: "x", ingredients: ["y"], steps: ["z"], origin: "link", sourceUrl: "https://example.com/r" }).recipe;
  assert.equal(ok.source_url, "https://example.com/r");
  const bad = R.normalizeRecipe({ name: "x", ingredients: ["y"], steps: ["z"], origin: "link", sourceUrl: "javascript:alert(1)" }).recipe;
  assert.equal(bad.source_url, null);
});

test("'tested' counts other people who rated it 4 or 5, once each, never the author", () => {
  const authors = { "u-1": "author" };
  const meals = [
    { recipe_id: "u-1", user_id: "author", rating: 5 },
    { recipe_id: "u-1", user_id: "a", rating: 5 },
    { recipe_id: "u-1", user_id: "a", rating: 4 },
    { recipe_id: "u-1", user_id: "b", rating: 3 },
    { recipe_id: "u-1", user_id: "c", rating: 4 },
    { recipe_id: "mdb-1", user_id: "d", rating: 5 },
  ];
  assert.deepEqual(R.testedCounts(meals, authors), { "u-1": 2 });
  const row = R.toCatalogRow({ id: "u-1", user_id: "author", name: "X", shared: true }, "someone", 3);
  assert.deepEqual(row.community, { mine: false, shared: true, testedBy: 3, tested: true, origin: "typed" });
  assert.equal(row.user_id, undefined, "the author's id isn't passed on");
});

test("people see their own recipes and everyone's shared ones, not others' private ones", () => {
  const rows = [{ id: "1", user_id: "me", shared: false }, { id: "2", user_id: "you", shared: true }, { id: "3", user_id: "you", shared: false }];
  assert.deepEqual(R.visibleTo(rows, "me").map((r) => r.id), ["1", "2"]);
});

test("recipe pages: schema.org Recipe data is used when the page has it", () => {
  const html = `<html><head><title>Best Soup</title><script type="application/ld+json">{"@context":"https://schema.org","@graph":[{"@type":"WebPage"},{"@type":"Recipe","name":"Best Soup","recipeIngredient":["1 onion"],"recipeInstructions":[{"@type":"HowToStep","text":"Chop."}]}]}</script></head><body><p>Long story...</p></body></html>`;
  const out = R.recipeTextFromHtml(html);
  assert.equal(out.kind, "structured");
  assert.match(out.text, /1 onion/);
  assert.doesNotMatch(out.text, /Long story/);
  const plain = R.recipeTextFromHtml("<title>Soup</title><script>var x=1</script><p>Chop the onion.</p>");
  assert.equal(plain.kind, "page");
  assert.match(plain.text, /Chop the onion/);
  assert.doesNotMatch(plain.text, /var x/);
});

test("links to private or local addresses are recognized", () => {
  for (const ip of ["127.0.0.1", "10.1.2.3", "192.168.0.5", "172.20.1.1", "169.254.169.254", "::1", "::ffff:127.0.0.1", "fd00::1"]) assert.ok(R.isPrivateAddress(ip), ip);
  for (const ip of ["8.8.8.8", "151.101.1.1", "2606:4700::1111"]) assert.ok(!R.isPrivateAddress(ip), ip);
});
