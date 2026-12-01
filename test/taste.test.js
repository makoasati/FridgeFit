import { test } from "node:test";
import assert from "node:assert/strict";
import { latestRatings, communityRatings, tasteNeighbours, forYou, cuisineCounts } from "../lib/taste.js";

// meals newest first, the way the server loads them
const meal = (user_id, recipe_id, rating) => ({ user_id, recipe_id, rating });

test("community rating: each cook's latest rating counts once", () => {
  const byUser = latestRatings([meal("a", "r1", 5), meal("a", "r1", 1), meal("b", "r1", 4), meal("c", "r1", null), meal("b", "r2", 3)]);
  assert.deepEqual(communityRatings(byUser), { r1: { avg: 4.5, count: 2 }, r2: { avg: 3, count: 1 } });
});

test("taste neighbours: cooks who rate the same recipes the same way, not the ones who disagree", () => {
  const byUser = latestRatings([
    meal("me", "x", 5), meal("me", "y", 1), meal("me", "z", 4),
    meal("twin", "x", 5), meal("twin", "y", 1), meal("twin", "z", 5), meal("twin", "new", 5),
    meal("opposite", "x", 1), meal("opposite", "y", 5), meal("opposite", "new", 1),
    meal("stranger", "x", 5), meal("stranger", "new", 2),           // only one recipe in common
  ]);
  const nb = tasteNeighbours("me", byUser);
  assert.deepEqual(nb.map((n) => n.userId), ["twin"]);
  assert.equal(nb[0].how, "ratings");
});

test("for you: needs two neighbour ratings, says why, and blends in the cuisine average", () => {
  const byUser = latestRatings([
    meal("me", "a", 5), meal("me", "b", 2), meal("me", "c", 4), meal("me", "d", 5),
    meal("n1", "a", 5), meal("n1", "b", 2), meal("n1", "dish", 5), meal("n1", "lonely", 5),
    meal("n2", "a", 4), meal("n2", "b", 2), meal("n2", "dish", 4),
  ]);
  const neighbours = tasteNeighbours("me", byUser);
  const counts = cuisineCounts(byUser.get("me"), (id) => ({ c: "Italian", d: "Italian" })[id]);
  assert.deepEqual(counts, { Italian: { avg: 4.5, count: 2 } });
  const f = forYou({ id: "dish", cuisine: "Thai" }, { viewerId: "me", byUser, neighbours, cuisineCounts: counts });
  assert.equal(f.basis, "cooks");
  assert.ok(f.rating > 4.4 && f.rating <= 5, String(f.rating));
  assert.equal(f.reason, "Cooks with your taste loved it");
  assert.equal(forYou({ id: "lonely", cuisine: "Thai" }, { viewerId: "me", byUser, neighbours }), null, "one neighbour rating isn't enough");
  const cuisineOnly = forYou({ id: "pasta", cuisine: "Italian" }, { viewerId: "me", byUser, neighbours, cuisineCounts: counts });
  assert.deepEqual(cuisineOnly, { rating: 4.5, reason: "You rate Italian dishes 4.5 on average", basis: "cuisine", cooks: 0 });
  assert.equal(forYou({ id: "a" }, { viewerId: "me", byUser, neighbours }).basis, "you", "a recipe you rated shows your own rating");
});

test("new cooks with no ratings borrow taste from cooks who picked the same cuisines", () => {
  const byUser = latestRatings([meal("it1", "lasagne", 5), meal("it2", "lasagne", 4), meal("thai", "lasagne", 1)]);
  const prefsByUser = new Map([["it1", { cuisines: ["Italian", "French"] }], ["it2", { cuisines: ["Italian"] }], ["thai", { cuisines: ["Thai"] }]]);
  const prefs = { cuisines: ["Italian"] };
  const neighbours = tasteNeighbours("newbie", byUser, prefsByUser, prefs);
  assert.deepEqual(neighbours.map((n) => n.userId).sort(), ["it1", "it2"]);
  const f = forYou({ id: "lasagne", cuisine: "Italian" }, { viewerId: "newbie", byUser, neighbours, prefs });
  assert.equal(f.reason, "Cooks who also like Italian food loved it");
  assert.equal(f.rating, 4.3, "it2 (all Italian) counts more than it1 (Italian and French)");
  assert.equal(tasteNeighbours("newbie", byUser, prefsByUser, { cuisines: [] }).length, 0, "no setup answers, no stand-ins");
});
