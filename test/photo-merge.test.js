import { test } from "node:test";
import assert from "node:assert/strict";
import { normalName, mergeTiles, toPhoto, tilePlan } from "../lib/photo-merge.js";

test("names compare without filler words or plurals", () => {
  assert.equal(normalName("Fresh baby spinach (bag)"), "baby spinach");
  assert.equal(normalName("Red apples"), "red apple");
  assert.equal(normalName("Cherries"), "cherry");
  assert.equal(normalName("Tomatoes"), "tomato");
});

test("tile positions map back onto the whole photo", () => {
  assert.deepEqual(toPhoto({ x: 50, y: 50 }, { x: 50, y: 0, w: 50, h: 40 }), { x: 75, y: 20 });
  assert.deepEqual(toPhoto({ x: null, y: null }, { x: 0, y: 0, w: 50, h: 50 }), { x: null, y: null });
});

test("food seen in two overlapping tiles is listed once, keeping the surer answer", () => {
  const { items } = mergeTiles([
    { photo: 0, box: { x: 0, y: 0, w: 56, h: 40 }, items: [{ name: "Apples", confidence: "medium", x: 95, y: 90 }, { name: "Eggs", confidence: "high", x: 10, y: 10 }] },
    { photo: 0, box: { x: 44, y: 0, w: 56, h: 40 }, items: [{ name: "Red apples", confidence: "high", x: 10, y: 90 }] },
  ]);
  assert.equal(items.length, 2);
  const apples = items.find((i) => /apple/i.test(i.name));
  assert.equal(apples.confidence, "high");
  assert.equal(apples.photo, 0);
});

test("the same food far apart on one photo stays as two things", () => {
  const { items } = mergeTiles([
    { photo: 0, box: { x: 0, y: 0, w: 50, h: 50 }, items: [{ name: "Butter", confidence: "high", x: 10, y: 10 }] },
    { photo: 0, box: { x: 50, y: 50, w: 50, h: 50 }, items: [{ name: "Butter", confidence: "high", x: 90, y: 90 }] },
  ]);
  assert.equal(items.length, 2);
});

test("the same food in two photos is listed once", () => {
  const { items } = mergeTiles([
    { photo: 0, box: { x: 0, y: 0, w: 100, h: 100 }, items: [{ name: "Kefir", confidence: "low", x: 50, y: 50 }] },
    { photo: 1, box: { x: 0, y: 0, w: 100, h: 100 }, items: [{ name: "Kefir", confidence: "high", x: 20, y: 20 }] },
  ]);
  assert.equal(items.length, 1);
  assert.equal(items[0].photo, 1);
});

test("unclear things in the overlap are asked about once", () => {
  const { unclear } = mergeTiles([
    { photo: 0, box: { x: 0, y: 0, w: 56, h: 100 }, items: [], unclear: [{ description: "clear tub", guesses: [], x: 95, y: 50 }] },
    { photo: 0, box: { x: 44, y: 0, w: 56, h: 100 }, items: [], unclear: [{ description: "plastic tub", guesses: [], x: 5, y: 50 }] },
  ]);
  assert.equal(unclear.length, 1);
});

test("a scan stays at about 8 calls", () => {
  for (let n = 1; n <= 6; n++) assert.ok(n * tilePlan(n) <= 8, `${n} photos`);
});

test("two names for the same thing right next to each other are listed once", () => {
  const { items } = mergeTiles([
    { photo: 0, box: { x: 0, y: 0, w: 100, h: 100 }, items: [{ name: "Packaged ham or deli meat", confidence: "medium", x: 60, y: 50 }, { name: "Sliced ham or deli meat", confidence: "medium", x: 63, y: 52 }, { name: "Fresh parsley in a jar of water", confidence: "high", x: 20, y: 20 }] },
    { photo: 1, box: { x: 0, y: 0, w: 100, h: 100 }, items: [{ name: "Parsley", confidence: "medium", x: 50, y: 50 }] },
  ]);
  assert.equal(items.length, 2);
});
