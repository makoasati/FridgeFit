import { test } from "node:test";
import assert from "node:assert/strict";
import { build, fridgeRange } from "../scripts/build-foodkeeper.js";

// A small sample shaped like FoodKeeper's JSON (rows are lists of one-key objects). Not real USDA numbers.
const SAMPLE = { sheets: [
  { name: "Category", data: [[{ ID: 1 }, { Category_Name: "Poultry" }], [{ ID: 2 }, { Category_Name: "Produce" }, { Subcategory_Name: "Vegetables" }]] },
  { name: "Product", data: [
    [{ ID: 10 }, { Category_ID: 1 }, { Name: "Chicken" }, { Name_subtitle: "pieces" }, { Keywords: "Chicken thighs, chicken breast" }, { Refrigerate_Min: 1 }, { Refrigerate_Max: 2 }, { Refrigerate_Metric: "Days" }],
    [{ ID: 11 }, { Category_ID: 2 }, { Name: "Spinach" }, { Keywords: "baby spinach" }, { Refrigerate_Min: 3 }, { Refrigerate_Max: 5 }, { Refrigerate_Metric: "Days" }],
    [{ ID: 12 }, { Category_ID: 2 }, { Name: "Butter" }, { Refrigerate_Min: 1 }, { Refrigerate_Max: 2 }, { Refrigerate_Metric: "Months" }],
    [{ ID: 13 }, { Category_ID: 2 }, { Name: "Honey" }, { Pantry_Min: 1 }, { Pantry_Max: 2 }, { Pantry_Metric: "Years" }],
  ] },
] };

test("FoodKeeper rows become day ranges keyed by standard name, with units converted", () => {
  const { entries, skipped } = build(SAMPLE);
  assert.deepEqual([entries.chicken.fridgeMinDays, entries.chicken.fridgeMaxDays, entries.chicken.highRisk], [1, 2, true]);
  assert.equal(entries.spinach.fridgeMaxDays, 5);
  assert.equal(entries.butter.fridgeMaxDays, 60);          // months → days
  assert.equal(skipped, 1);                                  // honey has no fridge time
});

test("fridgeRange falls back to the date-on-package times", () => {
  assert.deepEqual(fridgeRange({ DOP_Refrigerate_Min: 3, DOP_Refrigerate_Max: 5, DOP_Refrigerate_Metric: "Weeks" }), { min: 21, max: 35, basis: "DOP_Refrigerate" });
  assert.equal(fridgeRange({ Name: "Rice" }), null);
});
