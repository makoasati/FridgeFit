import { test } from "node:test";
import assert from "node:assert/strict";
import { isInstruction, cleanRecipeSteps } from "../lib/steps.js";

test("instructions vs story text", () => {
  assert.ok(isInstruction("Bake the potatoes for 1 hour until soft."));
  assert.ok(isInstruction("Meanwhile, heat the oil in a pan."));
  assert.ok(isInstruction("Once golden, add the onions and stir."));
  assert.ok(!isInstruction("If you order kumpir in Turkey, the standard filling is first, lots of butter mashed into the potato, followed by cheese."));
  assert.ok(!isInstruction("There's then a row of other toppings that you can just point at to your heart's content."));
});

test("story recipes are left out; chatty intros are trimmed", () => {
  const story = { id: "k", steps: ["If you order kumpir in Turkey, the filling is butter then cheese.", "There's then a row of other toppings you can point at.", "You walk away with an over-stuffed potato."] };
  assert.equal(cleanRecipeSteps(story), null);
  const intro = { id: "c", steps: ["This dish reminds me of my grandmother.", "Heat the oil in a large pan.", "Add the chicken and brown on all sides.", "Simmer for 20 minutes and serve."] };
  assert.deepEqual(cleanRecipeSteps(intro).steps, intro.steps.slice(1));
  const fine = { id: "f", steps: ["Boil the pasta.", "Drain and toss with the sauce."] };
  assert.equal(cleanRecipeSteps(fine), fine);
});
