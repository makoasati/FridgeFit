import { test } from "node:test";
import assert from "node:assert/strict";
await import("../public/lib/ingredients.js");
await import("../public/lib/food.js");
await import("../public/lib/recalibrate.js");
const R = globalThis.FFRecalibrate;

const omelet = [
  "Whisk the eggs with a pinch of salt and pepper.",
  "Heat the olive oil in a pan over medium heat. Add the cherry tomatoes and cook 2 minutes.",
  "Add the baby spinach and stir until just wilted (about 1 minute).",
  "Pour in the eggs, sprinkle the feta cheese, and cook until set. Fold and serve.",
];

test("a step that names something left out is caught, plurals included", () => {
  const bad = R.stepsUsing(omelet, [{ ingredient: "Cherry tomatoes", change: "left out" }]);
  assert.deepEqual(bad.map((b) => b.index), [1]);
  assert.equal(R.stepsUsing(["Slice the tomato."], [{ ingredient: "Cherry tomatoes", change: "left out" }]).length, 1);
  assert.equal(R.stepsUsing(omelet, [{ ingredient: "Mushrooms", change: "left out" }]).length, 0);
});

test("a swap is fine when the step uses the new ingredient, wrong when it keeps the old one", () => {
  const swap = [{ ingredient: "Feta cheese", change: "swapped", useInstead: "Goat cheese" }];
  assert.equal(R.stepsUsing(["Crumble the goat cheese on top."], swap).length, 0);
  assert.equal(R.stepsUsing(["Crumble the feta on top."], swap).length, 1);
  // Same head word: only the full old name counts
  const same = [{ ingredient: "Cherry tomatoes", change: "swapped", useInstead: "Canned tomatoes" }];
  assert.equal(R.stepsUsing(["Add the canned tomatoes."], same).length, 0);
  assert.equal(R.stepsUsing(["Add the cherry tomatoes."], same).length, 1);
});

test("removing an ingredient never leaves it in a step, and keeps the rest of the step", () => {
  const out = R.removeIngredient(omelet, "Cherry tomatoes");
  assert.equal(R.stepsUsing(out, [{ ingredient: "Cherry tomatoes", change: "left out" }]).length, 0);
  assert.ok(out.some((s) => /olive oil/.test(s)), "the oil part of step 2 stays");
  assert.ok(!out.join(" ").includes("left out"));
  const noFeta = R.removeIngredient(omelet, "Feta cheese");
  assert.match(noFeta[3], /eggs/);
  assert.doesNotMatch(noFeta[3], /feta/i);
});

test("the code-only rewrite reads like a normal recipe", () => {
  assert.deepEqual(R.removeIngredient(omelet, "Cherry tomatoes"), [
    "Whisk the eggs with a pinch of salt and pepper.",
    "Heat the olive oil in a pan over medium heat.",
    "Add the baby spinach and stir until just wilted (about 1 minute).",
    "Pour in the eggs, sprinkle the feta cheese, and cook until set. Fold and serve.",
  ]);
  assert.equal(R.removeIngredient(omelet, "Feta cheese")[3], "Pour in the eggs and cook until set. Fold and serve.");
  assert.deepEqual(R.removeIngredient(["Add the spinach, tomatoes and onion."], "Tomatoes"), ["Add the spinach and onion."]);
  assert.deepEqual(R.removeIngredient(["Add the tomatoes and the onion."], "Tomatoes"), ["Add the onion."]);
});

test("a step that was only about the ingredient is dropped", () => {
  const out = R.removeIngredient(["Chop the parsley.", "Serve the soup."], "Parsley");
  assert.deepEqual(out, ["Serve the soup."]);
});
