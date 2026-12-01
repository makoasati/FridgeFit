import { test } from "node:test";
import assert from "node:assert/strict";
await import("../public/lib/ingredients.js");
await import("../public/lib/food.js");
const F = globalThis.FFFood;

test("standard names: receipt and recipe names land on the same food", () => {
  const cases = {
    "ORG BABY SPINACH 5OZ": "spinach",
    "Baby spinach": "spinach",
    "Chicken Thighs": "chicken",
    "boneless skinless chicken breast": "chicken",
    "Cherry tomatoes": "tomato",
    "Tomato Puree": "tomato paste",
    "Chopped tomatoes": "canned tomatoes",
    "Spring Onions": "green onion",
    "Minced Beef": "ground beef",
    "Beef Brisket": "beef",
    "Chicken Stock": "chicken stock",
    "Greek yogurt": "yogurt",
    "Double Cream": "cream",
    "Cream Cheese": "cream cheese",
    "Aubergine": "eggplant",
    "Courgettes": "zucchini",
    "Red Pepper": "bell pepper",
    "King Prawns": "shrimp",
    "Free-range eggs (12)": "eggs",
    "Parmigiano-Reggiano": "parmesan",
    "Basmati Rice": "rice",
    "Rice vinegar": "rice vinegar",
    "Spaghetti": "pasta",
    "Butter": "butter",
    "Peanut Butter": "peanut butter",
    "Buttermilk": "buttermilk",
    "Coriander": "cilantro",            // British recipes: the fresh herb
    "Fresh coriander": "cilantro",
    "Ground Coriander": "ground coriander",   // the spice: its own name, so it never reads as the herb
    "Coriander Seeds": "ground coriander",
    "Lamb Mince": "ground lamb",
    "Minced Pork": "ground pork",
    "Mince": "ground beef",
    "Egg Plants": "eggplant",
    "Bread Flour": "flour",
    "Breadcrumbs": "breadcrumbs",
    "Bay Leaves": "bay leaf",
  };
  for (const [input, want] of Object.entries(cases)) assert.equal(F.standardName(input), want, input);
});

test("bugs found in the first import's spot check stay fixed", () => {
  assert.ok(!F.allergensFor("Egg Plants").includes("Eggs"), "egg plants aren't eggs");
  assert.deepEqual(F.dislikesFor("Coriander"), ["Cilantro"], "plain coriander is cilantro for someone who dislikes it");
  assert.deepEqual(F.dislikesFor("Ground Coriander"), []);
  for (const s of ["Self-raising Flour", "Warm Water", "Extra Virgin Olive Oil", "Bread Flour", "Clear Honey", "Bay Leaves"]) {
    assert.ok(F.isPantryStaple(s), `${s} should be a pantry staple`);
  }
});

test("sameFood: specific and general versions match, different foods don't", () => {
  assert.ok(F.sameFood("Chicken breast", "chicken thighs"));
  assert.ok(F.sameFood("ORG BABY SPINACH", "Spinach"));
  assert.ok(F.sameFood("smoked paprika", "paprika"));
  assert.ok(!F.sameFood("Chicken stock", "Chicken"));
  assert.ok(!F.sameFood("Tomato paste", "Cherry tomatoes"));
  assert.ok(!F.sameFood("Peanut butter", "Butter"));
  assert.ok(!F.sameFood("Sweet potato", "Potato"));
  assert.ok(!F.sameFood("Allspice berries", "Strawberries"), "a spice isn't fruit");
  assert.ok(!F.sameFood("Juniper berries", "Blueberries"));
  assert.ok(F.sameFood("Mixed berries", "Strawberries"));
  assert.ok(F.isPantryStaple("Allspice berries"));
});

test("pantry staples are assumed on hand; perishables aren't", () => {
  for (const s of ["Salt", "Olive Oil", "Plain Flour", "ground cumin", "Soy Sauce", "Onion", "Garlic Clove", "Vegetable Stock"]) assert.ok(F.isPantryStaple(s), s);
  for (const s of ["Chicken", "Spinach", "Feta", "Eggs", "Milk", "Butter"]) assert.ok(!F.isPantryStaple(s), s);
});

test("allergens: conservative where it matters, no obvious false alarms", () => {
  const has = (name, a) => F.allergensFor(name).includes(a);
  assert.ok(has("Butter", "Dairy"));
  assert.ok(has("Parmesan", "Dairy"));
  assert.ok(has("Pesto", "Tree nuts") && has("Pesto", "Dairy"));
  assert.ok(has("Worcestershire Sauce", "Fish"));
  assert.ok(has("Mayonnaise", "Eggs"));
  assert.ok(has("Soy Sauce", "Gluten") && has("Soy Sauce", "Soy"));
  assert.ok(has("Oyster Sauce", "Shellfish"));
  assert.ok(has("Tahini", "Sesame"));
  assert.ok(has("Egg Noodles", "Eggs") && has("Egg Noodles", "Gluten"));
  assert.ok(!has("Peanut Butter", "Dairy"));
  assert.ok(has("Peanut Butter", "Peanuts"));
  assert.ok(!has("Coconut Milk", "Dairy"));
  assert.ok(!has("Butternut Squash", "Dairy"));
  assert.ok(!has("Cream of tartar", "Dairy"));
  assert.ok(!has("Nutmeg", "Tree nuts"));
  assert.ok(!has("Olive Oil", "Dairy"));
});

test("allergyHits checks tags and names, and handles written-in allergies", () => {
  const ings = [{ name: "Kiwi", allergens: [] }, { name: "Feta", allergens: ["Dairy"] }];
  assert.ok(F.allergyHits("Dairy", ings));
  assert.ok(F.allergyHits("Kiwi", ings));
  assert.ok(!F.allergyHits("Peanuts", ings));
  assert.ok(!F.allergyHits("No allergies", ings));
});

test("dislikes match the quiz options", () => {
  assert.deepEqual(F.dislikesFor("Chestnut mushrooms"), ["Mushrooms"]);
  assert.deepEqual(F.dislikesFor("Kalamata olives"), ["Olives"]);
  assert.deepEqual(F.dislikesFor("Olive oil"), []);
  assert.deepEqual(F.dislikesFor("Scotch bonnet"), ["Very spicy food"]);
  assert.deepEqual(F.dislikesFor("Bell pepper"), []);
});

test("high-risk foods (for the freshness check) include meat, fish, dairy and eggs", () => {
  for (const s of ["Chicken thighs", "Salmon", "Milk", "Greek yogurt", "Eggs", "Leftover curry"]) assert.ok(F.isHighRisk(s), s);
  for (const s of ["Spinach", "Carrots", "Apples"]) assert.ok(!F.isHighRisk(s), s);
});

test("typed-in allergies and dislikes match singular and plural, with aliases for groups", () => {
  const F = globalThis.FFFood;
  const has = (fn, term, name) => fn(term, [{ name }]);
  assert.equal(has(F.allergyHits, "Almonds", "almond flour"), true);
  assert.equal(has(F.allergyHits, "Kiwi", "kiwis"), true);
  assert.equal(has(F.allergyHits, "Strawberries", "strawberry"), true);
  assert.equal(has(F.allergyHits, "Milk", "butter"), true, "milk counts as dairy");
  assert.equal(has(F.allergyHits, "Red meat (alpha-gal)", "pork belly"), true);
  assert.equal(has(F.allergyHits, "Nightshades", "cherry tomatoes"), true);
  assert.equal(has(F.allergyHits, "No allergies", "peanuts"), false);
  assert.equal(has(F.dislikeHits, "Eggplant", "eggplants"), true);
  assert.equal(has(F.dislikeHits, "Seafood", "king prawns"), true);
  assert.equal(has(F.dislikeHits, "Bell peppers", "red pepper"), true);
  assert.equal(has(F.dislikeHits, "Bell peppers", "black pepper"), false);
  assert.equal(has(F.dislikeHits, "Onions", "red onion"), true);
  assert.equal(has(F.dislikeHits, "Pork", "porkchop"), false, "whole words only");
  assert.equal(has(F.dislikeHits, "Mushrooms", "shiitake"), true);
  assert.ok(F.COMMON_ALLERGIES.includes("Peanuts") && F.COMMON_DISLIKES.includes("Mushrooms"));
});

test("dietary needs: each diet keeps out what it should, from ingredients, the name and the category", () => {
  const F = globalThis.FFFood;
  const r = (name, ingredients, category = "Miscellaneous") => ({ name, category, ingredients: ingredients.map((n) => ({ name: n })) });
  const veggieChili = r("Bean chili", ["kidney beans", "vegetable stock cube", "oyster mushrooms", "scotch bonnet"]);
  const carbonara = r("Carbonara", ["spaghetti", "pancetta", "eggs", "parmesan"], "Pasta");
  const beefStew = r("Beef stew", ["beef", "red wine", "carrots"], "Beef");
  const prawnRice = r("Prawn fried rice", ["prawns", "rice", "soy sauce"], "Seafood");
  const creamyChicken = r("Creamy chicken", ["chicken thighs", "double cream"], "Chicken");
  assert.equal(F.dietBlocks("Vegetarian", veggieChili), false, "kidney beans, veg stock and oyster mushrooms are vegetarian");
  assert.equal(F.dietBlocks("Vegetarian", carbonara), true);
  assert.equal(F.dietBlocks("Vegan", r("Toast", ["bread", "butter"])), true);
  assert.equal(F.dietBlocks("Pescatarian", prawnRice), false);
  assert.equal(F.dietBlocks("Pescatarian", beefStew), true);
  assert.equal(F.dietBlocks("Halal", beefStew), true, "red wine");
  assert.equal(F.dietBlocks("Halal", veggieChili), false, "scotch bonnet is a pepper");
  assert.equal(F.dietBlocks("Halal", r("Salad", ["lettuce", "red wine vinegar"])), false, "wine vinegar is fine");
  assert.equal(F.dietBlocks("Kosher", prawnRice), true, "shellfish");
  assert.equal(F.dietBlocks("Kosher", creamyChicken), true, "meat with dairy");
  assert.equal(F.dietBlocks("No pork", carbonara), true);
  assert.equal(F.dietBlocks("No beef", beefStew), true);
  assert.equal(F.dietBlocks("Gluten-free", carbonara), true);
  assert.equal(F.dietBlocks("Gluten-free", r("Kale and rice", ["kale", "rice flour", "buckwheat"])), false);
  assert.equal(F.dietBlocks("Dairy-free", creamyChicken), true);
  assert.equal(F.dietBlocks("Low-carb", carbonara), false, "low-carb is a preference, not a ban");
  assert.ok(F.carbShare(carbonara) > 0);
  assert.equal(F.dietBlocksFood("Vegetarian", "chicken stock cube"), true);
  assert.equal(F.dietBlocksFood("Vegan", "oat milk"), false);
});

test("specific cheeses don't match a plain block of cheese", () => {
  const F = globalThis.FFFood;
  assert.ok(!F.sameFood("Farmers cheese", "Block cheese"), "farmer's cheese isn't any cheese");
  assert.ok(F.sameFood("Farmer's cheese", "Cottage cheese"), "it's a fresh cheese, like cottage cheese and ricotta");
  assert.ok(F.sameFood("Quark", "Ricotta"));
  assert.ok(!F.sameFood("Goat cheese", "Cheese"));
  assert.ok(!F.sameFood("Crumbled blue cheese", "Shredded cheese"));
  assert.ok(F.sameFood("Shredded cheese", "Block cheese"), "plain cheese still matches plain cheese");
  assert.ok(F.allergensFor("Farmers cheese").includes("Dairy"));
});

test("ready-made dishes are their own food, not the ingredient in their name", () => {
  // "Sushi rolls" used to become "bread" and show up on a jamón toast as "use today"
  for (const [dish, ingredient] of [["Sushi rolls", "bread"], ["California roll", "bread"], ["Spring rolls", "bread"], ["Egg rolls", "eggs"],
    ["Cinnamon rolls", "bread"], ["Sausage rolls", "sausage"], ["Chicken burrito", "chicken"], ["Leftover chicken curry", "chicken"], ["Chicken nuggets", "chicken"]]) {
    assert.equal(F.sameFood(dish, ingredient), false, `${dish} should not count as ${ingredient}`);
  }
  // Plain rolls are still bread, and curry/pizza ingredients still work
  assert.equal(F.standardName("Dinner rolls"), "bread");
  assert.equal(F.standardName("Crusty bread rolls"), "bread");
  assert.equal(F.isPantryStaple("curry powder"), true);
});

test("the master ingredient list: products named after a food aren't that food", () => {
  const cases = {
    "Egg Noodles": "noodles", "Black Eyed Peas": "black-eyed peas", "Yellow Split Peas": "split peas", "Sugar Snap Peas": "snap peas",
    "Pork Shoulder Steaks": "pork", "Beef Tomatoes": "tomato", "Condensed Milk": "condensed milk", "Ice Cream": "ice cream",
    "Coconut Cream": "coconut milk", "Cream of tartar": "cream of tartar", "Rice Flour": "rice flour", "Rice Vermicelli": "noodles",
    "Potato Starch": "potato starch", "Sun-Dried Tomatoes": "sun-dried tomatoes", "Kaffir Lime Leaves": "lime leaves",
    "Apple Cider Vinegar": "cider vinegar", "Banana Leaves": "banana leaves", "Banana Pepper": "banana pepper",
    "Corn Tortillas": "corn tortillas", "Sweet Chilli Sauce": "sweet chili sauce", "Red Pepper Flakes": "chili powder",
    "Ground Ginger": "ground ginger", "Garlic Powder": "garlic powder", "Celery Salt": "celery salt", "Shrimp Paste": "shrimp paste",
    "Tamarind Paste": "tamarind", "Raspberry Jam": "jam", "Jamón Ibérico": "ham", "Butter Beans": "butter beans", "Chick peas": "chickpeas",
    "Chicken sausages": "sausage", "Turkey ham": "ham", "Szechuan Peppercorns": "sichuan pepper", "Pasta water": "water",
    "Corn Flour": "cornstarch", "Bicarbonate of Soda": "baking soda", "Sesame Seed Oil": "sesame oil", "Sushi rice": "rice",
    "Ground cardomom": "cardamom", "Challots": "shallot", "Bok choi": "bok choy", "Yucca": "cassava", "Fish fillets": "fish fillet",
  };
  for (const [input, want] of Object.entries(cases)) assert.equal(F.standardName(input), want, input);
});

test("prep notes after a comma don't change the food", () => {
  assert.equal(F.standardName("ground white pepper, for the shrimp"), "white pepper");
  assert.equal(F.standardName("garlic cloves, minced"), "garlic");
  assert.equal(F.standardName("salt, or"), "salt");
  assert.equal(F.standardName("large shrimp, peeled and deveined"), "shrimp");
});

test("standard names stay standard: a saved 'salad greens' still matches lettuce", () => {
  for (const e of globalThis.FFIngredients.INGREDIENTS) assert.equal(F.standardName(e.name), e.name, e.name);
  assert.ok(F.sameFood("salad greens", "Iceberg lettuce"));
  assert.equal(F.standardName("plant milk"), "plant milk", "not milk");
  assert.equal(F.standardName("butter bean"), "butter beans", "not butter");
});

test("every substitute and 'also accepts' name is a standard name in the list, so matching can find it", () => {
  for (const e of globalThis.FFIngredients.INGREDIENTS) {
    for (const name of [...e.subs.map((s) => s.use), ...e.accepts]) {
      assert.equal(F.standardName(name), name, `${e.name} → ${name}`);
      assert.ok(F.entryFor(name), `${e.name} → ${name} is in the list`);
    }
  }
});

test("covers: a general ingredient accepts specific foods, not the other way round", () => {
  assert.ok(F.covers("cheese", F.standardName("Mature cheddar")));
  assert.ok(F.covers("cheese", F.standardName("Mozzarella")));
  assert.ok(!F.covers("cheddar", F.standardName("Cheese")));
  assert.ok(F.covers("beans", F.standardName("Cannellini beans")));
  assert.ok(F.covers("fish fillet", F.standardName("Cod")));
  assert.ok(F.covers("orange juice", F.standardName("Oranges")));
  assert.ok(!F.covers("orange", F.standardName("Orange juice")));
});

test("confirmed substitutes come from the list; conditional ones say when", () => {
  const subs = F.substitutesFor("Shallots").map((s) => s.use);
  assert.ok(subs.includes("onion") && subs.includes("red onion"));
  assert.ok(F.substitutesFor("Buttermilk").some((s) => s.use === "milk" && !s.when));
  assert.ok(F.substitutesFor("White wine").every((s) => s.when), "stock for wine only works in some dishes");
  assert.deepEqual(F.substitutesFor("Cucumber"), []);
});
