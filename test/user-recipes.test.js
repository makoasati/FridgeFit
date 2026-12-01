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
  // A can or pack size in brackets stays with the amount (it used to swallow the food's name)
  assert.deepEqual(R.splitIngredientLine("2 cans (15 oz) chickpeas, drained"), { qty: "2 cans (15 oz)", name: "chickpeas, drained" });
  assert.deepEqual(R.splitIngredientLine("1 (14 oz) can diced tomatoes"), { qty: "1 can (14 oz)", name: "diced tomatoes" });
  assert.deepEqual(R.splitIngredientLine("2 (6 oz) salmon fillets"), { qty: "2 (6 oz)", name: "salmon fillets" });
  assert.deepEqual(R.splitIngredientLine("Salt (optional)"), { qty: "", name: "Salt (optional)" });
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
  assert.deepEqual(row.community, { mine: false, shared: true, testedBy: 3, tested: true, origin: "typed", safetyNote: null });
  assert.equal(row.user_id, undefined, "the author's id isn't passed on");
});

test("people see their own recipes and everyone's public ones: shared, passed the AI check, not hidden", () => {
  const rows = [
    { id: "1", user_id: "me", shared: false },
    { id: "2", user_id: "you", shared: true, review_status: "ok" },
    { id: "3", user_id: "you", shared: false, review_status: "ok" },
    { id: "4", user_id: "you", shared: true, review_status: "rejected" },
    { id: "5", user_id: "you", shared: true, review_status: "unchecked" },
    { id: "6", user_id: "you", shared: true, review_status: "ok", hidden: true },
    { id: "7", user_id: "me", shared: true, review_status: "rejected" },
  ];
  assert.deepEqual(R.visibleTo(rows, "me").map((r) => r.id), ["1", "2", "7"]);
});

test("only the author sees how the AI check went; everyone sees the safety note", () => {
  const row = { id: "u-2", user_id: "author", name: "Rare burger", shared: true, review_status: "rejected", review_note: "Missing steps.", safety_note: "Cook to 160°F.", duplicate_of: "mdb-9" };
  const mine = R.toCatalogRow(row, "author").community;
  assert.equal(mine.review, "rejected");
  assert.equal(mine.reviewNote, "Missing steps.");
  assert.equal(mine.duplicateOf, "mdb-9");
  assert.equal(mine.public, false);
  const theirs = R.toCatalogRow({ ...row, review_status: "ok" }, "someone").community;
  assert.equal(theirs.safetyNote, "Cook to 160°F.");
  assert.equal(theirs.reviewNote, undefined);
  assert.equal(theirs.review, undefined);
});

test("pasted text is its own origin", () => {
  assert.equal(R.normalizeRecipe({ name: "x", ingredients: ["y"], steps: ["z"], origin: "text" }).recipe.origin, "text");
});

test("duplicate candidates: same name or mostly the same ingredients, best first", () => {
  const ing = (...names) => names.map((name) => ({ name, canonical: name.toLowerCase() }));
  const catalog = [
    { id: "a", name: "Chicken Tikka Masala", ingredients: ing("Chicken", "Yogurt", "Tomato", "Cream") },
    { id: "b", name: "Beef Stew", ingredients: ing("Beef", "Carrot", "Potato") },
    { id: "c", name: "Butter chicken", ingredients: ing("Chicken", "Yogurt", "Tomato", "Butter") },
    { id: "self", name: "Chicken tikka masala", ingredients: ing("Chicken") },
  ];
  const mine = { name: "Easy chicken tikka masala", ingredients: ing("Chicken", "Yogurt", "Tomato", "Cream") };
  const out = R.duplicateCandidates(mine, catalog, { exceptId: "self" });
  assert.equal(out[0].id, "a");
  assert.ok(!out.some((x) => x.id === "b"), "an unrelated recipe isn't a candidate");
  assert.ok(!out.some((x) => x.id === "self"), "the recipe itself is skipped");
  assert.deepEqual(out[0].ingredients, ["Chicken", "Yogurt", "Tomato", "Cream"]);
});

test("stats: saves count people, % would make again needs 3 answers and uses each cook's latest", () => {
  const marks = [
    { recipe_id: "r1", user_id: "a", mark: "saved" },
    { recipe_id: "r1", user_id: "b", mark: "saved" },
    { recipe_id: "r1", user_id: "c", mark: "rejected" },
    { recipe_id: "r2", user_id: "a", mark: "saved" },
  ];
  const meals = [   // newest first
    { recipe_id: "r1", user_id: "a", make_again: true },
    { recipe_id: "r1", user_id: "a", make_again: false },
    { recipe_id: "r1", user_id: "b", make_again: true },
    { recipe_id: "r1", user_id: "c", make_again: false },
    { recipe_id: "r1", user_id: "d", make_again: null },
    { recipe_id: "r2", user_id: "b", make_again: true },
  ];
  const s = R.recipeStats(marks, meals);
  assert.deepEqual(s.r1, { saves: 2, makeAgainYes: 2, makeAgainAnswers: 3, makeAgainPct: 67 });
  assert.deepEqual(s.r2, { saves: 1, makeAgainYes: 1, makeAgainAnswers: 1, makeAgainPct: null }, "too few answers for a %");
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

test("recipe photos: @id references, http falling back to og:image, entities, twitter:image", () => {
  const graph = (recipeImage, extra = []) => `<script type="application/ld+json">${JSON.stringify({ "@context": "https://schema.org", "@graph": [
    { "@type": "ImageObject", "@id": "https://site.example/#primaryimage", url: "https://site.example/hero.jpg" }, ...extra,
    { "@type": "Recipe", name: "Melt", recipeIngredient: ["bread"], recipeInstructions: ["Toast."], image: recipeImage }] })}</script>`;
  assert.equal(R.recipeTextFromHtml(graph({ "@id": "https://site.example/#primaryimage" })).image, "https://site.example/hero.jpg", "image given by @id");
  assert.equal(R.recipeTextFromHtml(graph([{ "@type": "ImageObject", contentUrl: "https://site.example/c.jpg" }])).image, "https://site.example/c.jpg", "contentUrl");
  const og = `<meta content="https://cdn.example.com/og.jpg?w=1200&#038;h=630" property="og:image">`;
  assert.equal(R.recipeTextFromHtml(graph("http://old.example/a.jpg") + og).image, "https://cdn.example.com/og.jpg?w=1200&h=630", "http schema image falls back to og:image, with &#038; decoded");
  assert.equal(R.recipeTextFromHtml(graph(null) + og).image, "https://cdn.example.com/og.jpg?w=1200&h=630", "no schema image: og:image");
  assert.equal(R.recipeTextFromHtml(`<meta name="twitter:image" content="https://cdn.example.com/tw.jpg"><p>Mix.</p>`).image, "https://cdn.example.com/tw.jpg");
  assert.equal(R.pageImage(`<meta property="og:image" content="https://x.example/p.jpg">`, null, null), "https://x.example/p.jpg");
});

test("links to private or local addresses are recognized", () => {
  for (const ip of ["127.0.0.1", "10.1.2.3", "192.168.0.5", "172.20.1.1", "169.254.169.254", "::1", "::ffff:127.0.0.1", "fd00::1"]) assert.ok(R.isPrivateAddress(ip), ip);
  for (const ip of ["8.8.8.8", "151.101.1.1", "2606:4700::1111"]) assert.ok(!R.isPrivateAddress(ip), ip);
});

test("recipe photos: the widest of several sizes, never a thumbnail over the share image", () => {
  const ld = (image, og = "") => `${og}<script type="application/ld+json">${JSON.stringify({ "@type": "Recipe", name: "Cookies", recipeIngredient: ["flour"], recipeInstructions: ["Bake."], image })}</script>`;
  const big = "https://site.example/cookies.jpg";
  assert.equal(R.recipeTextFromHtml(ld([`${big}?fit=225%2C126`, `${big}?fit=320%2C180`, big])).image, big, "smallest-first list (Pinch of Yum style)");
  assert.equal(R.recipeTextFromHtml(ld(["https://site.example/c-150x150.jpg", "https://site.example/c-1200x800.jpg"])).image, "https://site.example/c-1200x800.jpg", "WordPress size suffix");
  assert.equal(R.recipeTextFromHtml(ld([{ "@type": "ImageObject", url: "https://site.example/s.jpg", width: 300 }, { "@type": "ImageObject", url: "https://site.example/l.jpg", width: 1600 }])).image, "https://site.example/l.jpg", "ImageObject width");
  assert.equal(R.recipeTextFromHtml(ld("https://site.example/t.jpg?w=200", `<meta property="og:image" content="https://site.example/share.jpg">`)).image, "https://site.example/share.jpg", "thumbnail loses to og:image");
});

test("link imports keep the recipe page's photo: schema.org image first, then og:image, https only", () => {
  const ld = (image) => `<script type="application/ld+json">${JSON.stringify({ "@type": "Recipe", name: "Bread", recipeIngredient: ["flour"], recipeInstructions: ["Bake."], image })}</script>`;
  assert.equal(R.recipeTextFromHtml(ld("https://cdn.example.com/a.jpg")).image, "https://cdn.example.com/a.jpg");
  assert.equal(R.recipeTextFromHtml(ld(["https://cdn.example.com/1.jpg", "https://cdn.example.com/2.jpg"])).image, "https://cdn.example.com/1.jpg");
  assert.equal(R.recipeTextFromHtml(ld({ "@type": "ImageObject", url: "https://cdn.example.com/obj.jpg" })).image, "https://cdn.example.com/obj.jpg");
  const og = `<meta property="og:image" content="/img/hero.jpg"><p>Mix the flour.</p>`;
  assert.equal(R.recipeTextFromHtml(og, 30000, "https://site.example/recipe").image, "https://site.example/img/hero.jpg", "relative og:image made full");
  assert.equal(R.recipeTextFromHtml(ld("http://insecure.example/a.jpg")).image, null, "no plain http images");
  assert.equal(R.recipeTextFromHtml("<p>No photo here</p>").image, null);
  // Saved only for link imports, and only an https link
  const base = { name: "x", ingredients: ["y"], steps: ["z"] };
  assert.equal(R.normalizeRecipe({ ...base, origin: "link", imageUrl: "https://cdn.example.com/a.jpg" }).recipe.image_url, "https://cdn.example.com/a.jpg");
  assert.equal(R.normalizeRecipe({ ...base, origin: "typed", imageUrl: "https://cdn.example.com/a.jpg" }).recipe.image_url, null);
  assert.equal(R.normalizeRecipe({ ...base, origin: "link", imageUrl: "javascript:alert(1)" }).recipe.image_url, null);
});

test("saved recipes get today's food rules: farmer's cheese stored as plain 'cheese' is a fresh cheese now", () => {
  const row = { id: "u-9", user_id: "me", name: "Khachapuri", ingredients: [{ key: "cheese", name: "Farmers cheese", qty: "1 cup", canonical: "cheese", pantry: false }] };
  assert.equal(R.toCatalogRow(row, "me").ingredients[0].canonical, "ricotta");
  assert.equal(R.toCatalogRow(row, "me", 0).image_url, null);
  assert.equal(R.toCatalogRow({ ...row, image_url: "https://cdn.example.com/k.jpg" }, "me").image_url, "https://cdn.example.com/k.jpg");
});
