import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
await import("../public/lib/units.js");
const U = globalThis.FFUnits;

test("amounts parse: fractions, mixed numbers, unicode, ranges, dual measures", () => {
  assert.deepEqual(U.parseAmount("2-1/2 cups chopped"), { qty: 2.5, qtyMax: null, unit: "cup", rest: "chopped" });
  assert.equal(U.parseAmount("1 1/2 lbs").qty, 1.5);
  assert.equal(U.parseAmount("½ cup").qty, 0.5);
  assert.equal(U.parseAmount("1/4 cup").qty, 0.25);
  assert.deepEqual([U.parseAmount("2-3 tbsp").qty, U.parseAmount("2-3 tbsp").qtyMax, U.parseAmount("2-3 tbsp").unit], [2, 3, "tbsp"]);
  assert.equal(U.parseAmount("25g/1oz").unit, "g", "the first of a dual measure");
  assert.equal(U.parseAmount("6 cloves").unit, null);
  assert.equal(U.parseAmount("pinch").qty, null);
});

test("recipe amounts read in both systems; spoons, counts and vague amounts stay as written", () => {
  const both = (s) => [U.formatAmount(s, "us"), U.formatAmount(s, "metric")];
  assert.deepEqual(both("375g"), ["13 oz", "375g"]);
  assert.deepEqual(both("2.5kg"), ["5½ lb", "2.5kg"]);
  assert.deepEqual(both("800ml"), ["3⅓ cups", "800ml"]);
  assert.deepEqual(both("1/2 cup"), ["1/2 cup", "120 ml"]);
  assert.deepEqual(both("8 oz"), ["8 oz", "230 g"]);
  assert.deepEqual(both("200-250g"), ["7–9 oz", "200-250g"]);
  assert.deepEqual(both("2 x 400g tins"), ["2 x 14 oz tins", "2 x 400g tins"]);
  assert.deepEqual(both("1 cut into 1/2-inch cubes"), ["1 cut into 1/2-inch cubes", "1 cut into 1.5 cm cubes"]);
  for (const same of ["1 tsp", "2-3 tbsp", "6 cloves", "pinch", "2 large", "to taste"]) assert.deepEqual(both(same), [same, same]);
});

test("every amount in the catalog converts without errors, and none is left in the other system", { skip: !fs.existsSync("data/mealdb-raw.json") && "no local catalog download" }, () => {
  const raw = JSON.parse(fs.readFileSync("data/mealdb-raw.json", "utf8"));
  const meals = raw.meals || raw;
  const amounts = [...new Set(meals.flatMap((m) => Array.from({ length: 20 }, (_, i) => (m[`strMeasure${i + 1}`] || "").trim()).filter(Boolean)))];
  const metricLeft = /\d\s?-?(g\b|kg|ml|cm|mm|grams?|litres?)/i;
  const usLeft = /\d[\d\s/½¼¾⅓⅔⅛-]*\s?-?(cups?|oz\b|ounces?|lbs?\b|pints?|inch(es)?)/i;
  for (const a of amounts) {
    const us = U.formatAmount(a, "us");
    const metric = U.formatAmount(a, "metric");
    assert.ok(us && metric && !/NaN|undefined/.test(us + metric), a);
    assert.ok(!metricLeft.test(us), `US still metric: ${a} → ${us}`);
    assert.ok(!usLeft.test(metric), `metric still US: ${a} → ${metric}`);
  }
});

test("steps gain the other measure in brackets, temperatures included, without doubling ones already given", () => {
  assert.equal(U.convertText("Bake at 180C for 20 mins.", "us"), "Bake at 180C (350°F) for 20 mins.");
  assert.equal(U.convertText("Bake at 350°F.", "metric"), "Bake at 350°F (175°C).");
  assert.equal(U.convertText("Heat oven to 180°C (350°F).", "us"), "Heat oven to 180°C (350°F).");
  assert.equal(U.convertText("Heat oven to 180°C (350°F).", "metric"), "Heat oven to 180°C (350°F).");
  assert.equal(U.convertText("Add 25g/1oz butter.", "us"), "Add 25g/1oz butter.");
  assert.equal(U.convertText("Add 2 cups of stock.", "metric"), "Add 2 cups (480 ml) of stock.");
  assert.equal(U.convertText("Use a 9-inch pan.", "metric"), "Use a 9-inch (23 cm) pan.");
  assert.equal(U.convertText("Simmer for 10 minutes.", "us"), "Simmer for 10 minutes.");
});

test("shopping amounts: what to buy, added up, rounded to what a shop sells", () => {
  assert.deepEqual(U.shoppingAmount("375g"), { v: 375, u: "g" });
  assert.deepEqual(U.shoppingAmount("2 Juice"), { v: 2, u: "count" });
  assert.equal(U.shoppingAmount("1 tbsp"), null, "you buy a jar, not a tablespoon");
  assert.equal(U.shoppingAmount("pinch"), null);
  assert.deepEqual(U.addAmounts({ v: 200, u: "g" }, { v: 300, u: "g" }), { v: 500, u: "g" });
  assert.deepEqual(U.addAmounts({ v: 2, u: "count" }, { v: 300, u: "g" }), { v: 2, u: "count" }, "different kinds aren't mixed");
  assert.equal(U.formatShopping({ v: 375, u: "g" }, "us"), "about 1 lb");
  assert.equal(U.formatShopping({ v: 200, u: "g" }, "us"), "about 8 oz");
  assert.equal(U.formatShopping({ v: 500, u: "g" }, "us"), "about 1¼ lb");
  assert.equal(U.formatShopping({ v: 375, u: "g" }, "metric"), "400 g");
  assert.equal(U.formatShopping({ v: 800, u: "ml" }, "us"), "about 3½ cups");
  assert.equal(U.formatShopping({ v: 2.5, u: "count" }, "us"), "3");
  assert.equal(U.formatShopping({ v: 3785, u: "ml" }, "us"), "1 gallon");
});

test("typed list items: amounts at the front or the back", () => {
  assert.deepEqual(U.parseTyped("2 lemons"), { name: "lemons", amount: { v: 2, u: "count" } });
  assert.deepEqual(U.parseTyped("milk 1 gallon"), { name: "milk", amount: { v: 3785, u: "ml" } });
  assert.deepEqual(U.parseTyped("500g mince"), { name: "mince", amount: { v: 500, u: "g" } });
  assert.deepEqual(U.parseTyped("2 large onions"), { name: "large onions", amount: { v: 2, u: "count" } });
  assert.deepEqual(U.parseTyped("eggs"), { name: "eggs", amount: null });
});

test("pan sizes convert as a pair", () => {
  assert.equal(FFUnitsConvert("Line a 20 x 30cm tin.", "us"), "Line a 20 x 30cm (8 x 12 inches) tin.");
  assert.equal(FFUnitsConvert("Use a 9x13-inch pan.", "metric"), "Use a 9x13-inch (23 x 33 cm) pan.");
});
function FFUnitsConvert(t, s) { return U.convertText(t, s); }
