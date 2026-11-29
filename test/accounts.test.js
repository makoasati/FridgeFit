import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createStore } from "../lib/store.js";
import { loadMe, saveProfile, syncInventory, syncMarks, chargeAI, deleteUserData, itemToRow, rowToItem, logEvent, saveShopping } from "../lib/user-data.js";
import { pkcePair, localUserId, googleAuthorizeUrl, providerAuthorizeUrl, enabledProviders, exchangeCode, explainAuthError } from "../lib/auth.js";

const tmpStore = () => createStore({ env: {}, file: path.join(fs.mkdtempSync(path.join(os.tmpdir(), "ff-")), "db.json") });
const alice = { id: localUserId("alice@example.com"), email: "alice@example.com" };
const bob = { id: localUserId("bob@example.com"), email: "bob@example.com" };

test("a new person has no profile and an empty list", async () => {
  const me = await loadMe(tmpStore(), alice, { limit: 40 });
  assert.equal(me.profile, null);
  assert.deepEqual(me.inventory, []);
  assert.deepEqual(me.marks, { saved: [], rejected: [] });
  assert.deepEqual(me.usage, { today: 0, limit: 40 });
});

test("profile and quiz answers survive a reload", async () => {
  const store = tmpStore();
  await saveProfile(store, alice, { prefs: { allergies: ["Peanuts"], time: "30 min" }, tasteAnswers: { shakshuka: "yes" }, setupDone: true });
  const me = await loadMe(store, alice, { limit: 40 });
  assert.deepEqual(me.profile.prefs.allergies, ["Peanuts"]);
  assert.equal(me.profile.tasteAnswers.shakshuka, "yes");
  assert.equal(me.profile.setupDone, true);
});

test("grocery items round-trip, keeping display fields", async () => {
  const item = { id: "item-milk", name: "Whole milk", canonical: "milk", qty: "1 gal", category: "Dairy",
    purchasedOn: "2026-11-25", minDays: 5, maxDays: 7, highRisk: true, source: "receipt", emoji: "🥛", status: "confirmed" };
  const back = rowToItem(itemToRow(item, alice.id));
  assert.equal(back.emoji, "🥛");
  assert.equal(back.status, "confirmed");          // the review state in the app
  assert.equal(back.stock, "have");                // stock state in the database
  assert.equal(back.purchasedOn, "2026-11-25");
  assert.equal(back.maxDays, 7);
  assert.equal(back.highRisk, true);
});

test("syncing the list saves new items and marks dropped ones removed", async () => {
  const store = tmpStore();
  await syncInventory(store, alice, { items: [{ id: "a", name: "Spinach" }, { id: "b", name: "Eggs" }] });
  const r = await syncInventory(store, alice, { items: [{ id: "b", name: "Eggs", qty: "6" }] });
  assert.equal(r.removed, 1);
  const me = await loadMe(store, alice, { limit: 40 });
  assert.deepEqual(me.inventory.map((i) => i.id), ["b"]);
  assert.equal(me.inventory[0].qty, "6");
  const removed = await store.select("inventory_items", { user_id: alice.id, id: "a" });
  assert.equal(removed[0].status, "removed");
});

test("one person never sees another person's groceries, even with the same item id", async () => {
  const store = tmpStore();
  await syncInventory(store, alice, { items: [{ id: "item-milk", name: "Alice's milk" }] });
  await syncInventory(store, bob, { items: [{ id: "item-milk", name: "Bob's milk" }] });
  assert.equal((await loadMe(store, alice, { limit: 40 })).inventory[0].name, "Alice's milk");
  assert.equal((await loadMe(store, bob, { limit: 40 })).inventory[0].name, "Bob's milk");
});

test("garbage dates and numbers don't reach the database", () => {
  const row = itemToRow({ id: "x", name: "Thing", purchasedOn: "next tuesday", minDays: "soon", stock: "eaten" }, alice.id);
  assert.equal(row.purchased_on, null);
  assert.equal(row.min_days, null);
  assert.equal(row.status, "have");
});

test("saved and rejected recipes are replaced, not appended", async () => {
  const store = tmpStore();
  await syncMarks(store, alice, { saved: ["r1", "r2"], rejected: [{ recipeId: "r3", reason: "Too long" }] });
  await syncMarks(store, alice, { saved: ["r2"], rejected: [{ recipeId: "r3", reason: "Too long" }, "r4"] });
  const me = await loadMe(store, alice, { limit: 40 });
  assert.deepEqual(me.marks.saved, ["r2"]);
  assert.deepEqual(me.marks.rejected.map((r) => r.recipeId).sort(), ["r3", "r4"]);
  assert.equal(me.marks.rejected.find((r) => r.recipeId === "r3").reason, "Too long");
});

test("the daily AI limit blocks the call after the limit, per person and per day", async () => {
  const store = tmpStore();
  const day1 = new Date("2026-11-28T10:00:00Z");
  for (let i = 1; i <= 3; i++) assert.equal((await chargeAI(store, alice, 3, day1)).allowed, true);
  const fourth = await chargeAI(store, alice, 3, day1);
  assert.equal(fourth.allowed, false);
  assert.equal(fourth.count, 4);
  assert.equal((await chargeAI(store, bob, 3, day1)).allowed, true);                              // Bob has his own count
  assert.equal((await chargeAI(store, alice, 3, new Date("2026-11-29T00:01:00Z"))).allowed, true); // a new day resets
});

test("deleting the account removes every row for that person and nobody else's", async () => {
  const store = tmpStore();
  for (const u of [alice, bob]) {
    await saveProfile(store, u, { prefs: { cuisines: ["Thai"] } });
    await syncInventory(store, u, { items: [{ id: "a", name: "Tofu" }] });
    await syncMarks(store, u, { saved: ["r1"] });
    await logEvent(store, u, { type: "Setup", message: "hi" });
    await chargeAI(store, u, 40);
  }
  await deleteUserData(store, alice);
  for (const t of ["profiles", "inventory_items", "recipe_marks", "events", "ai_usage"]) {
    assert.equal((await store.select(t, { user_id: alice.id })).length, 0, `${t} still has Alice's rows`);
    assert.equal((await store.select(t, { user_id: bob.id })).length, 1, `${t} lost Bob's rows`);
  }
});

test("Supabase requests send the key the right way and use equality filters", async () => {
  const calls = [];
  const fakeFetch = async (url, init) => { calls.push({ url, init }); return { ok: true, text: async () => "[]" }; };
  const sb = createStore({ env: { SUPABASE_URL: "https://x.supabase.co/", SUPABASE_SECRET_KEY: "sb_secret_abc" }, fetchImpl: fakeFetch });
  await sb.select("inventory_items", { user_id: "u 1", status: "have" }, { order: "created_at", limit: 5 });
  await sb.upsert("recipe_marks", [{ a: 1 }], "user_id,recipe_id,mark");
  assert.equal(sb.kind, "supabase");
  assert.equal(calls[0].url, "https://x.supabase.co/rest/v1/inventory_items?select=*&user_id=eq.u%201&status=eq.have&order=created_at.asc&limit=5");
  assert.equal(calls[0].init.headers.apikey, "sb_secret_abc");
  assert.equal(calls[0].init.headers.Authorization, undefined);   // new-style keys aren't JWTs
  assert.match(calls[1].url, /on_conflict=user_id%2Crecipe_id%2Cmark$/);
  assert.match(calls[1].init.headers.Prefer, /merge-duplicates/);
  const legacy = createStore({ env: { SUPABASE_URL: "https://x.supabase.co", SUPABASE_SERVICE_ROLE_KEY: "eyJabc" }, fetchImpl: fakeFetch });
  await legacy.select("profiles", {});
  assert.equal(calls[2].init.headers.Authorization, "Bearer eyJabc");
});

test("Supabase errors come back as readable messages", async () => {
  const fakeFetch = async () => ({ ok: false, status: 409, text: async () => JSON.stringify({ message: "duplicate key" }) });
  const sb = createStore({ env: { SUPABASE_URL: "https://x.supabase.co", SUPABASE_SECRET_KEY: "k" }, fetchImpl: fakeFetch });
  await assert.rejects(sb.insert("profiles", [{}]), /Database error \(409\): duplicate key/);
});

test("PKCE: the challenge is the SHA-256 of the verifier, and the Google URL carries it", () => {
  const { verifier, challenge } = pkcePair();
  assert.match(verifier, /^[A-Za-z0-9_-]{43}$/);
  assert.notEqual(verifier, challenge);
  const url = new URL(googleAuthorizeUrl({ redirectTo: "https://app.example/auth/callback", challenge, env: { SUPABASE_URL: "https://x.supabase.co" } }));
  assert.equal(url.pathname, "/auth/v1/authorize");
  assert.equal(url.searchParams.get("provider"), "google");
  assert.equal(url.searchParams.get("code_challenge"), challenge);
  assert.equal(url.searchParams.get("redirect_to"), "https://app.example/auth/callback");
});

test("exchanging the code returns the person's id and lowercase email", async () => {
  let sent;
  const fakeFetch = async (url, init) => { sent = { url, body: JSON.parse(init.body) };
    return { ok: true, text: async () => JSON.stringify({ access_token: "t", user: { id: "abc", email: "Alice@Example.com", app_metadata: { provider: "google" } } }) }; };
  const user = await exchangeCode({ code: "c1", verifier: "v1", env: { SUPABASE_URL: "https://x.supabase.co", SUPABASE_PUBLISHABLE_KEY: "pk" }, fetchImpl: fakeFetch });
  assert.deepEqual(user, { id: "abc", email: "alice@example.com", provider: "google" });
  assert.match(sent.url, /\/auth\/v1\/token\?grant_type=pkce$/);
  assert.deepEqual(sent.body, { auth_code: "c1", code_verifier: "v1" });
});

test("sign-in errors are explained in plain words", () => {
  assert.match(explainAuthError(Object.assign(new Error("Email rate limit exceeded"), { status: 429 })), /Too many sign-in emails/);
  assert.match(explainAuthError(new Error("Token has expired or is invalid")), /expired/);
});

test("local ids are stable and UUID-shaped", () => {
  assert.equal(localUserId("A@b.com"), localUserId("a@b.com"));
  assert.match(localUserId("a@b.com"), /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-8[0-9a-f]{3}-[0-9a-f]{12}$/);
});

/* ---------------- meals, progress and learning ---------------- */
import { addMeal, updateMeal, history } from "../lib/user-data.js";

test("a cooked meal is saved, then gets its rating and follow-up", async () => {
  const store = tmpStore();
  const { id } = await addMeal(store, alice, { recipeId: "mdb-1", recipeName: "Shakshuka", usedItems: [{ id: "a", name: "Eggs", urgency: "long" }, { id: "b", name: "Spinach", urgency: "urgent" }], swaps: ["feta → halloumi"] });
  await updateMeal(store, alice, id, { notes: "Too salty" });
  await updateMeal(store, alice, id, { rating: 5, followUp: { taste: "Loved it", recipe: ["Make again"] } });
  const [m] = await store.select("meals", { user_id: alice.id });
  assert.equal(m.rating, 5);
  assert.equal(m.notes, "Too salty");
  assert.equal(m.follow_up_done, true);
  assert.deepEqual(m.swaps, ["feta → halloumi"]);
});

test("someone else's meal can't be updated", async () => {
  const store = tmpStore();
  const { id } = await addMeal(store, alice, { recipeId: "mdb-1", recipeName: "X" });
  await assert.rejects(updateMeal(store, bob, id, { rating: 1 }), /wasn't found/);
});

test("progress counts meals, food used before it went off, food thrown out and the average rating", async () => {
  const store = tmpStore();
  const m1 = await addMeal(store, alice, { recipeId: "r1", recipeName: "One", usedItems: [{ id: "a", urgency: "urgent" }, { id: "b", urgency: "soon" }, { id: "c", urgency: "long" }] });
  const m2 = await addMeal(store, alice, { recipeId: "r2", recipeName: "Two", usedItems: [{ id: "d", urgency: "week" }] });
  await updateMeal(store, alice, m1.id, { rating: 5, followUp: {} });
  await updateMeal(store, alice, m2.id, { rating: 2, followUp: {} });
  await syncInventory(store, alice, { items: [{ id: "x", name: "Milk", stock: "spoiled" }, { id: "y", name: "Eggs" }] });
  const h = await history(store, alice, { catalog: [{ id: "r1", cuisine: "Thai" }, { id: "r2", cuisine: "British" }] });
  assert.deepEqual(h.progress, { mealsCooked: 2, itemsUsedBeforeBad: 2, itemsThrownOut: 1, averageRating: 3.5, ratedMeals: 2 });
  assert.deepEqual(h.liked, { recipeIds: ["r1"], cuisines: ["Thai"] });
  assert.deepEqual(h.disliked.recipeIds, ["r2"]);
  assert.equal(h.recentRatings.length, 2);
});

test("the follow-up waits until the next local day, using the person's time zone", async () => {
  const store = tmpStore();
  // Cooked at 9 pm in Chicago on Nov 28 = 03:00 UTC on Nov 29
  await store.insert("meals", [{ user_id: alice.id, recipe_id: "r1", recipe_name: "Late dinner", cooked_at: "2026-11-29T03:00:00.000Z" }]);
  const sameNight = await history(store, alice, { today: "2026-11-28", tzOffset: 360 });
  assert.equal(sameNight.pendingFollowUp, null, "not the same evening");
  const nextMorning = await history(store, alice, { today: "2026-11-29", tzOffset: 360 });
  assert.equal(nextMorning.pendingFollowUp.recipeName, "Late dinner", "asked the next morning, not a day late");
});

test("a skipped follow-up isn't asked again", async () => {
  const store = tmpStore();
  const { id } = await addMeal(store, alice, { recipeId: "r1", recipeName: "X" });
  await store.update("meals", { id }, { cooked_at: "2026-11-01T18:00:00.000Z" });
  assert.ok((await history(store, alice, { today: "2026-11-28" })).pendingFollowUp);
  await updateMeal(store, alice, id, { skipFollowUp: true });
  assert.equal((await history(store, alice, { today: "2026-11-28" })).pendingFollowUp, null);
});

/* ---------------- Gmail beta access ---------------- */
import { gmailAccess, requestGmail, listGmailRequests, decideGmail, GMAIL_TESTER_CAP } from "../lib/user-data.js";

test("someone asks for Gmail access, the admin approves, and they see it as approved", async () => {
  const store = tmpStore();
  assert.equal(await gmailAccess(store, alice), null);
  await requestGmail(store, alice, { gmailAddress: " Alice.Cooks@Gmail.com " });
  assert.deepEqual(await gmailAccess(store, alice).then((a) => [a.status, a.gmailAddress]), ["requested", "alice.cooks@gmail.com"]);
  const list = await listGmailRequests(store);
  assert.equal(list.requests[0].signinEmail, "alice@example.com");
  await decideGmail(store, { userId: alice.id, status: "approved" });
  assert.equal((await gmailAccess(store, alice)).status, "approved");
  assert.equal((await listGmailRequests(store)).approvedCount, 1);
});

test("a bad address is refused, and a decided request can't be changed by the user", async () => {
  const store = tmpStore();
  await assert.rejects(requestGmail(store, alice, { gmailAddress: "not an email" }), /Gmail address/);
  await requestGmail(store, alice, { gmailAddress: "a@gmail.com" });
  await requestGmail(store, alice, { gmailAddress: "b@gmail.com" });            // still waiting: can fix a typo
  assert.equal((await gmailAccess(store, alice)).gmailAddress, "b@gmail.com");
  await decideGmail(store, { userId: alice.id, status: "declined" });
  await assert.rejects(requestGmail(store, alice, { gmailAddress: "c@gmail.com" }), /full/);
});

test("approvals stop at Google's 100-tester limit", async () => {
  const store = tmpStore();
  const rows = Array.from({ length: GMAIL_TESTER_CAP }, (_, i) => ({ user_id: `u${i}`, gmail_address: `t${i}@gmail.com`, status: "approved" }));
  await store.insert("gmail_access", rows);
  await requestGmail(store, bob, { gmailAddress: "bob@gmail.com" });
  await assert.rejects(decideGmail(store, { userId: bob.id, status: "approved" }), /100 test users/);
  await decideGmail(store, { userId: "u0", status: "declined" });
  await decideGmail(store, { userId: bob.id, status: "approved" });
  assert.equal((await gmailAccess(store, bob)).status, "approved");
});

test("Microsoft sign-in asks Supabase for the azure provider with the email scope", () => {
  const url = new URL(providerAuthorizeUrl({ provider: "azure", redirectTo: "https://app.example/auth/callback", challenge: "c", env: { SUPABASE_URL: "https://x.supabase.co" } }));
  assert.equal(url.searchParams.get("provider"), "azure");
  assert.equal(url.searchParams.get("scopes"), "email");
  const google = new URL(googleAuthorizeUrl({ redirectTo: "https://app.example/auth/callback", challenge: "c", env: { SUPABASE_URL: "https://x.supabase.co" } }));
  assert.equal(google.searchParams.get("scopes"), null);
});

test("sign-in buttons follow the providers switched on in Supabase", async () => {
  const fetchImpl = async () => ({ ok: true, json: async () => ({ external: { google: true, azure: true, github: true, email: true } }) });
  assert.deepEqual(await enabledProviders({ env: { SUPABASE_URL: "https://x.supabase.co", SUPABASE_PUBLISHABLE_KEY: "k" }, fetchImpl }), ["google", "azure"]);
});

test("the shopping list saves with the account, comes back on load, and keeps only clean fields", async () => {
  const store = tmpStore();
  await saveShopping(store, alice, { items: [
    { id: "b1", name: "Lemons", qty: "2", aisle: "Produce", for: [{ recipeId: "r1", name: "Tandoori chicken" }], checked: false, extra: "dropped" },
    { id: "b2", name: "Ginger", checked: true },
    { name: "no id" },
  ] });
  const me = await loadMe(store, alice, { limit: 40 });
  assert.equal(me.shopping.length, 2);
  assert.deepEqual(me.shopping[0], { id: "b1", name: "Lemons", qty: "2", aisle: "Produce", amount: null, for: [{ recipeId: "r1", name: "Tandoori chicken" }], checked: false, addedAt: null });
  assert.equal(me.shopping[1].checked, true);
  assert.deepEqual((await loadMe(store, bob, { limit: 40 })).shopping, [], "someone else's list stays theirs");
});
