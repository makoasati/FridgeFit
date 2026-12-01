import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pickDue, reminderContent, mimeMessage, base64url } from "../lib/reminders.js";
import { createStore } from "../lib/store.js";
import { addMeal, saveProfile, remindersDue, markReminded, rateFromEmail, stopReminders, updateMeal } from "../lib/user-data.js";

const H = 3600_000;
const NOW = Date.parse("2026-11-30T22:00:00Z");
const meal = (id, user, hoursAgo, extra = {}) => ({ id, user_id: user, recipe_name: "Tandoori Chicken", cooked_at: new Date(NOW - hoursAgo * H).toISOString(), rating: null, follow_up_done: false, reminded_at: null, ...extra });
const people = new Map([
  ["a", { email: "a@example.com", reminders: true }],
  ["b", { email: "b@example.com", reminders: false }],
  ["c", { email: "demo-1@demo.fridgefit.app" }],
  ["d", { email: "d@example.com" }],
]);

test("reminders go to people who cooked 14 to 48 hours ago, one meal each, never to opted-out or demo accounts", () => {
  const due = pickDue([
    meal("m1", "a", 20), meal("m2", "a", 30),          // newest of a's two meals
    meal("m3", "b", 20),                                // turned emails off
    meal("m4", "c", 20),                                // demo visitor
    meal("m5", "d", 5), meal("m6", "d", 60),            // too soon, too late
    meal("m7", "d", 24, { rating: 4 }),                 // already rated
  ], people, NOW);
  assert.deepEqual(due.map((d) => d.meal.id), ["m1"]);
  assert.equal(due[0].email, "a@example.com");
});

test("the email has five star links, the app link and a way to stop, and plain text that matches", () => {
  const c = reminderContent({ recipeName: "Tandoori Chicken\r\nBcc: x@y.z", usedItems: [{ name: "Chicken thighs" }, { name: "Yogurt" }],
    links: { rate: (n) => `https://app/api/rate?t=T&s=${n}`, app: "https://app/", stop: "https://app/api/reminders/stop?t=S" } });
  assert.equal(c.subject, "How was the Tandoori Chicken Bcc: x@y.z?");   // no header injection
  for (const n of [1, 2, 3, 4, 5]) { assert.ok(c.html.includes(`s=${n}`)); assert.ok(c.text.includes(`s=${n}`)); }
  assert.match(c.text, /You used up chicken thighs and yogurt/);
  assert.ok(c.html.includes("reminders/stop"));
  assert.ok(!/[—!]/.test(c.text));
  const raw = mimeMessage({ from: "fridgefitapp@gmail.com", to: "a@example.com", ...c, boundary: "B" });
  assert.match(raw, /^From: FridgeFit <fridgefitapp@gmail.com>\r\nTo: a@example.com\r\nSubject: How was/);
  assert.ok(!/[+/=]/.test(base64url(raw)));
});

test("rating from the email fills an empty rating only, and stopping turns emails off", async () => {
  const store = createStore({ env: {}, file: path.join(fs.mkdtempSync(path.join(os.tmpdir(), "ff-")), "db.json") });
  const user = { id: "u1", email: "u1@example.com" };
  await saveProfile(store, user, { prefs: {} });
  const { id } = await addMeal(store, user, { recipeId: "r1", recipeName: "Dal" });
  const [row] = await store.select("meals", { id });
  await store.update("meals", { id }, { cooked_at: new Date(Date.now() - 20 * H).toISOString() });
  assert.equal((await remindersDue(store)).length, 1);
  await markReminded(store, id);
  assert.equal((await remindersDue(store)).length, 0);
  assert.ok(row);

  const first = await rateFromEmail(store, { userId: "u1", mealId: id, stars: 4 });
  assert.deepEqual([first.rating, first.already], [4, false]);
  const second = await rateFromEmail(store, { userId: "u1", mealId: id, stars: 1 });   // a second tap doesn't overwrite
  assert.deepEqual([second.rating, second.already], [4, true]);
  await assert.rejects(rateFromEmail(store, { userId: "someone-else", mealId: id, stars: 5 }), /wasn't found/);
  await assert.rejects(rateFromEmail(store, { userId: "u1", mealId: id, stars: 9 }), /1 to 5/);

  const { id: id2 } = await addMeal(store, user, { recipeId: "r2", recipeName: "Soup" });
  await store.update("meals", { id: id2 }, { cooked_at: new Date(Date.now() - 20 * H).toISOString() });
  await stopReminders(store, "u1");
  assert.equal((await remindersDue(store)).length, 0);
  await updateMeal(store, user, id2, { skipFollowUp: true });
});

test("no email for a meal evaluated in the app; an email rating shows up in the app's follow-up", async () => {
  const { stillNeedsReminder, history } = await import("../lib/user-data.js");
  const store = createStore({ env: {}, file: path.join(fs.mkdtempSync(path.join(os.tmpdir(), "ff-")), "db.json") });
  const user = { id: "u2", email: "u2@example.com" };
  await saveProfile(store, user, { prefs: {} });
  const yesterday = new Date(Date.now() - 20 * H).toISOString();
  const add = async (name) => { const { id } = await addMeal(store, user, { recipeId: name, recipeName: name }); await store.update("meals", { id }, { cooked_at: yesterday }); return id; };

  const followedUp = await add("followed-up");
  assert.equal(await stillNeedsReminder(store, followedUp), true);
  await updateMeal(store, user, followedUp, { rating: 5, followUp: { taste: "Loved it" } });   // the in-app follow-up
  assert.equal(await stillNeedsReminder(store, followedUp), false);
  assert.equal((await remindersDue(store)).length, 0);

  const dismissed = await add("dismissed");
  await updateMeal(store, user, dismissed, { skipFollowUp: true });                         // "Not now" in the app
  assert.equal((await remindersDue(store)).length, 0);

  const emailed = await add("emailed");
  await rateFromEmail(store, { userId: "u2", mealId: emailed, stars: 4 });
  assert.equal((await remindersDue(store)).length, 0);
  const h = await history(store, user, {});
  assert.equal(h.pendingFollowUp.id, emailed);
  assert.equal(h.pendingFollowUp.rating, 4);
});
