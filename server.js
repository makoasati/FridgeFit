// FridgeFit backend: serves the app, keeps the API keys off the browser, calls the AI,
// connects to Gmail (read-only) to find grocery receipts, and logs every AI request.
// Runs two ways:
//   - on your laptop:  `npm start` (or the start file). Logs go to logs/ai-log.jsonl and http://localhost:3000/log
//   - on Vercel:       api/index.js wraps the same handler. Logs go to the Vercel dashboard (Logs tab)
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import Anthropic from "@anthropic-ai/sdk";
import { mergeTiles, tilePlan } from "./lib/photo-merge.js";
import { pickTonightRecipes, detectPhotoItems, detectPhotoTiles, readReceipt, suggestSwaps, recalibrateRecipe, importRecipe, checkRecipe } from "./ai.js";
import * as userRecipes from "./lib/user-recipes.js";
import dns from "node:dns";
import { createStore, supabaseConfigured } from "./lib/store.js";
import {
  authConfigured, pkcePair, providerAuthorizeUrl, enabledProviders, sendEmailSignIn, verifyEmailCode, exchangeCode,
  deleteAuthUser, explainAuthError, localUserId,
} from "./lib/auth.js";
import {
  loadMe, saveProfile, syncInventory, syncMarks, logEvent, chargeAI, deleteUserData, addMeal, updateMeal, history,
  gmailAccess, requestGmail, listGmailRequests, decideGmail,
  listSenders, addSender, removeSender, senderMap, verifySender, seenMessageIds, markSeen, getSetting, setSetting, learningMetrics, saveShopping,
} from "./lib/user-data.js";
import * as rank from "./lib/rank.js";
import { learnedForAI, globalStats } from "./lib/learn.js";
import * as taste from "./lib/taste.js";
import { cleanRecipeSteps } from "./lib/steps.js";
import {
  gmailMessageText, gmailHeader, fromIsAuthentic, ownerOf, senderCodeIn, gmailForwardingConfirmation, addressesIn, newSenderCode,
  outlookAuthorizeUrl, OUTLOOK_TOKEN_URL, OUTLOOK_SCOPES, pickOutlookReceipts, outlookMessageText,
} from "./lib/mail.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const envFile = path.join(here, ".env");
if (fs.existsSync(envFile)) process.loadEnvFile(envFile);

const ON_VERCEL = !!process.env.VERCEL;
// On a laptop without Supabase, there's one implicit person and data goes to data/local-db.json.
// Hosted, Supabase is required: without it there's nowhere to keep anyone's data.
const LOCAL_MODE = !ON_VERCEL && !authConfigured();
const store = ON_VERCEL && !supabaseConfigured() ? null : createStore({ file: path.join(here, "data", "local-db.json") });
const PORT = Number(process.env.PORT) || 3000;
const PUBLIC_DIR = path.join(here, "public");
const LOG_DIR = path.join(here, "logs");
const LOG_FILE = path.join(LOG_DIR, "ai-log.jsonl");
const IMAGE_DIR = path.join(LOG_DIR, "images");
const IMAGE_TYPES = { "image/jpeg": ".jpg", "image/png": ".png", "image/webp": ".webp", "image/gif": ".gif" };

// Read on every request, so you can switch models or the simulated switch without restarting.
function readConfig() {
  return JSON.parse(fs.readFileSync(path.join(here, "config.json"), "utf8"));
}

const hasKey = () => (process.env.ANTHROPIC_API_KEY || "").trim().length > 0;

/* ------------------------------ accounts ------------------------------ */
// The real AI needs a signed-in person, and each person gets a daily number of AI requests
// (aiDailyLimit in config.json), so nobody with the link can run up the bill.

const SESSION_COOKIE = "ff_session";
const PKCE_COOKIE = "ff_pkce";
const SESSION_DAYS = 30;
const LOCAL_USER = { id: localUserId("laptop@fridgefit.local"), email: "you (on this laptop)", local: true };

function currentUser(req) {
  const raw = cookies(req)[SESSION_COOKIE];
  const s = raw ? unseal(raw) : null;
  if (s && s.id && s.exp > Date.now()) return { id: s.id, email: s.email };
  if (LOCAL_MODE) return LOCAL_USER;
  return null;
}

// Demo visitors get their own fresh account (so nobody sees anyone else's groceries), on this domain
const DEMO_DOMAIN = "demo.fridgefit.app";
const isDemo = (user) => !!user && String(user.email || "").endsWith("@" + DEMO_DOMAIN);

function startSession(req, res, user) {
  addCookie(req, res, SESSION_COOKIE, seal({ id: user.id, email: user.email, exp: Date.now() + SESSION_DAYS * 864e5 }), SESSION_DAYS * 86400);
}

const dailyLimit = (user) => isDemo(user) ? Number(readConfig().demoAiDailyLimit) || 15 : Number(readConfig().aiDailyLimit) || 40;

function status(req) {
  const config = readConfig();
  const user = currentUser(req);
  const base = {
    signedIn: !!user,
    user: user ? { email: user.email, local: !!user.local, admin: isAdmin(user), demo: isDemo(user) } : null,
    accounts: LOCAL_MODE ? "local" : store && authConfigured() ? "ready" : "not-set-up",
    devLogin: devLoginAllowed(),
    providers: signInProviders(),
  };
  if (config.useSimulatedAI) return { ...base, mode: "simulated", reason: "useSimulatedAI is true in config.json", model: null };
  if (!hasKey()) return { ...base, mode: "simulated", reason: "No API key set", model: null };
  return { ...base, mode: "real", model: config.model, provider: config.provider };
}

// Sign-in buttons follow what's switched on in Supabase, checked at most every 5 minutes.
const PROVIDERS = { list: ["google"], at: 0 };
function signInProviders() {
  if (LOCAL_MODE || !store || !authConfigured()) return [];
  if (Date.now() - PROVIDERS.at > 300_000) {
    PROVIDERS.at = Date.now();
    enabledProviders().then((list) => { PROVIDERS.list = list; }).catch(() => {});
  }
  return PROVIDERS.list;
}

const devLoginAllowed = () => !ON_VERCEL && process.env.DEV_LOGIN === "1";

/* ------------------------------ logging ------------------------------ */

function writeLog(entry) {
  const line = JSON.stringify({ time: new Date().toISOString(), ...entry });
  if (ON_VERCEL) return console.log(line);   // shows up in the Vercel dashboard, Logs tab
  fs.mkdirSync(LOG_DIR, { recursive: true });
  fs.appendFileSync(LOG_FILE, line + "\n");
}

/* ------------------------------ HTTP helpers ------------------------------ */

function sendJson(res, code, body) {
  res.statusCode = code;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.end(JSON.stringify(body));
}

function sendHtml(res, code, html) {
  res.statusCode = code;
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  res.end(html);
}

function readBody(req, limit = 2_000_000) {
  // On Vercel the platform has already read and parsed the body
  if (ON_VERCEL && req.body !== undefined) {
    if (typeof req.body === "string") return Promise.resolve(req.body ? JSON.parse(req.body) : {});
    return Promise.resolve(req.body || {});
  }
  return new Promise((resolve, reject) => {
    let data = "";
    req.on("data", (chunk) => {
      data += chunk;
      if (data.length > limit) reject(new Error("Request too large"));
    });
    req.on("end", () => {
      try { resolve(data ? JSON.parse(data) : {}); } catch (e) { reject(new Error("Body is not valid JSON")); }
    });
    req.on("error", reject);
  });
}

function cookies(req) {
  return Object.fromEntries(String(req.headers.cookie || "").split(";").map((c) => c.trim().split("=")).filter((p) => p[0])
    .map(([k, ...v]) => [k, decodeURIComponent(v.join("="))]));
}

function addCookie(req, res, name, value, maxAgeSeconds) {
  const secure = siteOrigin(req).startsWith("https") ? "; Secure" : "";
  const cookie = `${name}=${encodeURIComponent(value)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSeconds}${secure}`;
  const existing = res.getHeader("Set-Cookie");
  res.setHeader("Set-Cookie", existing ? [].concat(existing, cookie) : [cookie]);
}

/* What people see when the AI fails. The technical reason (explainError) goes to the logs and the on-screen
   log; the person gets plain words and a way forward, never an API error. */
function friendlyError(error) {
  const text = String(error?.message || "");
  if (/credit balance|billing|quota|insufficient/i.test(text)) return "FridgeFit's AI is taking a break right now. You can type your groceries in instead, and recipes still work.";
  if (error instanceof Anthropic.RateLimitError || error?.status === 529 || /overloaded/i.test(text)) return "The AI is busy right now. Try again in a minute, or type your groceries in.";
  if (error instanceof Anthropic.APIConnectionError) return "We couldn't reach the AI. Check your connection and try again.";
  if (error instanceof Anthropic.AuthenticationError || error instanceof Anthropic.PermissionDeniedError || error instanceof Anthropic.NotFoundError) return "FridgeFit's AI isn't available right now. You can type your groceries in instead, and recipes still work.";
  if (error instanceof Anthropic.BadRequestError) return "The AI couldn't read that one. Try another photo, or type your groceries in.";
  if (error instanceof Anthropic.APIError) return "The AI had a problem. Try again in a minute, or type your groceries in.";
  return "Something went wrong reading that. Try again, or type your groceries in.";
}

// http://localhost:3000 on a laptop, https://<your-app>.vercel.app when hosted
function siteOrigin(req) {
  const host = req.headers["x-forwarded-host"] || req.headers.host || `localhost:${PORT}`;
  const proto = req.headers["x-forwarded-proto"] || (/^(localhost|127\.0\.0\.1)(:|$)/.test(host) ? "http" : "https");
  return `${proto}://${host}`;
}

function explainError(error) {
  if (error instanceof Anthropic.AuthenticationError) return "The API key was rejected. Check that the whole key was pasted.";
  if (error instanceof Anthropic.PermissionDeniedError) return "This API key isn't allowed to use that model.";
  if (error instanceof Anthropic.NotFoundError) return "Model not found. Check the model name in config.json.";
  if (error instanceof Anthropic.RateLimitError) return "Rate limited by the API. Wait a minute and try again.";
  if (error instanceof Anthropic.BadRequestError) return `The API rejected the request: ${error.message}`;
  if (error instanceof Anthropic.APIConnectionError) return "Couldn't reach the API. Check your internet connection.";
  if (error instanceof Anthropic.APIError) return `API error ${error.status}: ${error.message}`;
  return error.message || String(error);
}

// Full prompts and answers are logged on a laptop, where they help you see what the AI did.
// Hosted, they'd be other people's groceries and emails in the Vercel logs, so only metadata is kept.
const detail = (x) => (ON_VERCEL ? undefined : x);

/* ------------------------------ recipe catalog ------------------------------ */
// The whole catalog is loaded once per server instance and kept for 10 minutes. Ranking runs over it
// in memory (a few milliseconds), which is simpler and faster than asking the database each time.

let catalogCache = { at: 0, recipes: null, loading: null };

async function loadCatalog() {
  if (catalogCache.recipes && Date.now() - catalogCache.at < 600_000) return catalogCache.recipes;
  if (catalogCache.loading) return catalogCache.loading;
  catalogCache.loading = (async () => {
    const all = [];
    for (let offset = 0; ; offset += 1000) {
      const page = await store.select("recipes", {}, { order: "id", limit: 1000, offset });
      all.push(...page);
      if (page.length < 1000) break;
    }
    // Story-style "steps" can't be cooked from: trim chatty intros, leave out recipes that are mostly story
    const cookable = all.map(cleanRecipeSteps).filter(Boolean);
    if (cookable.length < all.length) writeLog({ type: "catalog", event: "left_out_story_recipes", count: all.length - cookable.length });
    catalogCache = { at: Date.now(), recipes: cookable, loading: null };
    return cookable;
  })();
  try { return await catalogCache.loading; } finally { catalogCache.loading = null; }
}

// The context the app sends with every recipe request (see lib/rank.js)
function rankContext(body) {
  const list = (v) => (Array.isArray(v) ? v : []);
  return {
    inventory: list(body.inventory).slice(0, 300),
    prefs: body.prefs && typeof body.prefs === "object" ? body.prefs : {},
    tasteAnswers: list(body.tasteAnswers).slice(0, 50),
    minutesTonight: Number(body.minutesTonight) || 0,
    meal: ["breakfast", "lunch", "afternoon", "dinner", "late"].includes(body.meal) ? body.meal : "dinner",
    exclude: list(body.exclude).map(String).slice(0, 2000),
    liked: body.liked && typeof body.liked === "object" ? body.liked : {},
    disliked: body.disliked && typeof body.disliked === "object" ? body.disliked : {},
    learned: body.learned && typeof body.learned === "object" ? body.learned : {},
    global: {},
  };
}

// Everyone's meals per recipe (cook count, average rating), refreshed every 10 minutes. Gives new
// people a head start and fills the rating guess on cards. Only counts, never anyone's details.
const globalCache = { stats: {}, at: 0 };
async function loadGlobalStats() {
  if (!store || Date.now() - globalCache.at < 600_000) return globalCache.stats;
  globalCache.at = Date.now();
  try {
    const meals = await store.select("meals", {}, { columns: "recipe_id,rating", order: "cooked_at", desc: true, limit: 5000 });
    globalCache.stats = globalStats(meals);
  } catch (error) {
    writeLog({ type: "data_error", step: "global_stats", error: error.message });
  }
  return globalCache.stats;
}

// Saves and "% would make again" for every recipe (lib/user-recipes.js recipeStats), refreshed every
// 2 minutes and right after someone answers. Only counts leave the server, never who saved or cooked.
const statsCache = { stats: {}, at: 0 };
async function loadRecipeStats(force = false) {
  if (!store || (!force && Date.now() - statsCache.at < 120_000)) return statsCache.stats;
  statsCache.at = Date.now();
  let marks = [];
  let meals = [];
  try { marks = await store.select("recipe_marks", { mark: "saved" }, { columns: "recipe_id,user_id,mark", limit: 20000 }); }
  catch (error) { writeLog({ type: "data_error", step: "recipe_stats_saves", error: error.message }); }
  // make_again comes with migration 008; until it exists, saves still show
  try { meals = await store.select("meals", {}, { columns: "recipe_id,user_id,make_again", order: "cooked_at", desc: true, limit: 20000 }); }
  catch (error) { writeLog({ type: "data_error", step: "recipe_stats_make_again", error: error.message }); }
  statsCache.stats = userRecipes.recipeStats(marks, meals);
  return statsCache.stats;
}
const noStats = { saves: 0, makeAgainYes: 0, makeAgainAnswers: 0, makeAgainPct: null };

// Everyone's latest rating per recipe, and everyone's setup cuisines, for the community score and
// "For you" (lib/taste.js). Refreshed every 2 minutes and right after anyone rates a meal.
const tasteCache = { at: 0, byUser: new Map(), community: {}, prefsByUser: new Map() };
async function loadTaste(force = false) {
  if (!store || (!force && Date.now() - tasteCache.at < 120_000)) return tasteCache;
  tasteCache.at = Date.now();
  try {
    const meals = await store.select("meals", {}, { columns: "user_id,recipe_id,rating,cooked_at", order: "cooked_at", desc: true, limit: 50000 });
    const profiles = await store.select("profiles", {}, { columns: "user_id,prefs", limit: 10000 });
    const byUser = taste.latestRatings(meals);
    Object.assign(tasteCache, {
      byUser, community: taste.communityRatings(byUser),
      prefsByUser: new Map(profiles.map((p) => [p.user_id, { cuisines: (p.prefs && p.prefs.cuisines) || [], diets: (p.prefs && p.prefs.diets) || [] }])),
    });
  } catch (error) {
    writeLog({ type: "data_error", step: "taste", error: error.message });
  }
  return tasteCache;
}

// Sets ctx.forYou(recipe) for this person: their taste neighbours and own cuisine averages, worked out once
// per request. Used by ranking (lib/rank.js score) and for the "For you" number on cards.
async function addTaste(ctx, user, catalog) {
  const t = await loadTaste();
  ctx.community = t.community;
  if (!user) return ctx;
  const cuisineById = new Map((catalog || []).map((r) => [r.id, r.cuisine]));
  const prefs = { cuisines: (ctx.prefs && ctx.prefs.cuisines) || [], diets: (ctx.prefs && ctx.prefs.diets) || [] };
  const neighbours = taste.tasteNeighbours(user.id, t.byUser, t.prefsByUser, prefs);
  const cuisineCounts = taste.cuisineCounts(t.byUser.get(user.id), (id) => cuisineById.get(id));
  const memo = new Map();
  ctx.forYou = (recipe) => {
    if (!memo.has(recipe.id)) memo.set(recipe.id, taste.forYou(recipe, { viewerId: user.id, byUser: t.byUser, neighbours, cuisineCounts, prefs, covers: (a, b) => !!globalThis.FFFood?.cuisineCovers(a, b) }));
    return memo.get(recipe.id);
  };
  return ctx;
}

// What cards show: the community rating, and "For you" when there's something real behind it.
// predictedRating (used for "Highest rated" and the app's own ordering) is For you, else the community's.
function withPredictions(payload, ctx) {
  for (const r of Object.values(payload.recipes || {})) {
    r.ratings = (ctx.community || {})[r.id] || { avg: null, count: 0 };
    r.forYou = ctx.forYou ? ctx.forYou(r) : null;
    r.predictedRating = r.forYou ? r.forYou.rating : r.ratings.avg;
    r.stats = (ctx.stats || {})[r.id] || noStats;
  }
  return payload;
}

async function recipeRoute(req, res, job, { community = true } = {}) {
  const user = requireUser(req, res);
  if (!user) return;
  try {
    const body = await readBody(req);
    const catalog = await loadCatalog();
    if (!catalog.length) return sendJson(res, 503, { error: "The recipe catalog hasn't been imported yet (npm run import-recipes)." });
    const ctx = rankContext(body);
    ctx.global = await loadGlobalStats();
    ctx.stats = await loadRecipeStats();
    // Everything but the taste quiz also sees the person's own recipes and public community ones
    const all = community ? catalog.concat(await communityFor(user)) : catalog;
    await addTaste(ctx, user, all);
    sendJson(res, 200, withPredictions(job(all, ctx, body, user), ctx));
  } catch (error) {
    writeLog({ type: "recipe_error", path: req.url, error: error.message });
    sendJson(res, 500, { error: "Couldn't load recipes. Try again in a moment." });
  }
}

/* ------------------------- recipes people add themselves ------------------------- */
// Stored in the `user_recipes` table (columns listed in lib/user-recipes.js). Loaded once a minute with
// the "tested by" counts from everyone's meals, and reloaded right after anyone saves or deletes one.
const communityCache = { at: 0, rows: [], authors: {}, tested: {}, error: null };
async function loadCommunity(force = false) {
  if (!store) return communityCache;
  if (!force && Date.now() - communityCache.at < 60_000) return communityCache;
  try {
    const rows = await store.select("user_recipes", {}, { order: "created_at", desc: true, limit: 5000 });
    const authors = Object.fromEntries(rows.map((r) => [r.id, r.user_id]));
    const meals = rows.length ? await store.select("meals", {}, { columns: "recipe_id,user_id,rating", order: "cooked_at", desc: true, limit: 5000 }) : [];
    Object.assign(communityCache, { at: Date.now(), rows, authors, tested: userRecipes.testedCounts(meals, authors), error: null });
  } catch (error) {
    // Most likely the user_recipes table hasn't been created yet: carry on without community recipes
    if (communityCache.error !== error.message) writeLog({ type: "data_error", step: "user_recipes", error: error.message });
    Object.assign(communityCache, { at: Date.now(), rows: [], authors: {}, tested: {}, error: error.message });
  }
  return communityCache;
}
async function communityFor(user) {
  const c = await loadCommunity();
  return userRecipes.visibleTo(c.rows, user.id).map((r) => userRecipes.toCatalogRow(r, user.id, c.tested[r.id] || 0));
}
const NOT_SET_UP = "Saving your own recipes isn't set up on this server yet (the user_recipes table is missing).";

// Save (new or edited) one of the person's own recipes
async function saveUserRecipe(req, res) {
  const user = requireUser(req, res);
  if (!user) return;
  const body = await readBody(req);
  const { recipe, error } = userRecipes.normalizeRecipe(body.recipe || {});
  if (error) return sendJson(res, 400, { error });
  // Demo accounts are anonymous and short-lived: they can keep recipes, but not share them with everyone
  if (recipe.shared && isDemo(user)) recipe.shared = false;
  try {
    const id = typeof body.id === "string" && body.id.startsWith("u-") ? body.id : null;
    if (id) {
      const [existing] = await store.select("user_recipes", { id });
      if (!existing || existing.user_id !== user.id) return sendJson(res, 404, { error: "That recipe isn't yours to edit." });
    }
    const row = { ...recipe, id: id || `u-${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`, user_id: user.id,
      review_status: "unchecked", review_note: null, safety_note: null, duplicate_of: null };
    const ctx = rankContext(body);
    // Shared recipes go public once the AI check passes. Private ones aren't checked.
    let duplicate = null;
    if (row.shared) {
      const review = await reviewRecipe(req, user, row);
      Object.assign(row, review.fields);
      duplicate = review.duplicate;
    }
    try {
      await store.upsert("user_recipes", [row], "id");
    } catch (err) {
      // Before migration 009 the table has no image_url column: save the recipe without its photo
      if (!/image_url/.test(err.message)) throw err;
      delete row.image_url;
      await store.upsert("user_recipes", [row], "id");
    }
    const c = await loadCommunity(true);
    writeLog({ type: "user_recipe", event: id ? "edited" : "added", origin: row.origin, shared: row.shared, review: row.review_status });
    ctx.global = await loadGlobalStats();
    ctx.stats = await loadRecipeStats();
    await addTaste(ctx, user, []);
    const rows = [userRecipes.toCatalogRow(row, user.id, c.tested[row.id] || 0)];
    if (duplicate) rows.push(duplicate);
    const out = withPredictions(rank.byIds(rows, ctx, rows.map((r) => r.id)), ctx);
    sendJson(res, 200, {
      id: row.id, recipes: out.recipes, sharedBlocked: !!(body.recipe && body.recipe.shared && !row.shared),
      review: { status: row.review_status, note: row.review_note, safetyNote: row.safety_note, duplicateOf: duplicate ? { id: duplicate.id, name: duplicate.name } : null },
    });
  } catch (err) {
    writeLog({ type: "data_error", step: "save_user_recipe", error: err.message });
    sendJson(res, 503, { error: NOT_SET_UP });
  }
}

/* The AI check before a shared recipe goes public (ai.js checkRecipe). Returns the review columns to store,
   and the existing recipe when it's a duplicate. If the check can't run (AI off, daily limit, an error),
   the recipe is kept back as "unchecked" and the person can share it again later. */
async function reviewRecipe(req, user, row) {
  const unchecked = (note) => ({ fields: { review_status: "unchecked", review_note: note }, duplicate: null });
  if (status(req).mode !== "real") return unchecked("The community check isn't available right now, so this stays private for now. Save it again later to share it.");
  const usage = await chargeAI(store, user, dailyLimit(user));
  if (!usage.allowed) return unchecked(`You've used today's ${usage.limit} AI requests, so the community check couldn't run. Save it again tomorrow to share it.`);
  const config = readConfig();
  const started = Date.now();
  try {
    const catalog = (await loadCatalog().catch(() => [])).concat((await loadCommunity()).rows.filter((r) => userRecipes.isPublic(r) && r.id !== row.id));
    const existing = userRecipes.duplicateCandidates(row, catalog, { exceptId: row.id });
    const result = await checkRecipe({ recipe: row, existing }, config);
    const v = tidyAI(result.toolInput || {});
    writeLog({ type: "ai_request", step: "recipe_check", provider: config.provider, model: result.model, latencyMs: Date.now() - started,
      candidates: existing.length, request: detail(result.request), output: detail(v), usage: result.usage });
    const reasons = Array.isArray(v.reasons) ? v.reasons : [];
    const dupId = existing.some((e) => e.id === v.duplicateOf) ? v.duplicateOf : null;
    if (v.verdict === "reject") {
      const dupRow = dupId ? catalog.find((r) => r.id === dupId) : null;
      const duplicate = dupRow ? (dupRow.user_id ? userRecipes.toCatalogRow(dupRow, user.id) : dupRow) : null;
      const why = { not_a_recipe: "it doesn't look like a recipe", incomplete: "some amounts or steps are missing", unsafe: "it isn't safe to cook as written", inappropriate: "some of the wording can't be shared", duplicate: "it's already in FridgeFit" };
      return {
        fields: { review_status: "rejected", review_note: plainText(String(v.message || "")).slice(0, 300) || `Not shared: ${reasons.map((r) => why[r]).filter(Boolean).join(", ") || "it didn't pass the check"}.`, duplicate_of: duplicate ? duplicate.id : null },
        duplicate,
      };
    }
    return { fields: { review_status: "ok", review_note: null, safety_note: v.verdict === "publish_with_note" ? plainText(String(v.safetyNote || "")).slice(0, 300) || null : null }, duplicate: null };
  } catch (error) {
    const message = explainError(error);
    writeLog({ type: "ai_error", step: "recipe_check", model: config.model, latencyMs: Date.now() - started, error: message });
    return unchecked("The community check didn't work just now, so this stays private for now. Save it again to share it.");
  }
}

// "Report" on someone else's community recipe. REPORTS_TO_HIDE reports from different people hide it.
async function reportRecipe(req, res) {
  const user = requireUser(req, res);
  if (!user) return;
  const body = await readBody(req);
  const id = String(body.id || "");
  try {
    const [row] = await store.select("user_recipes", { id });
    if (!row || row.user_id === user.id || !userRecipes.isPublic(row)) return sendJson(res, 404, { error: "That recipe can't be reported." });
    await store.upsert("recipe_reports", [{ user_id: user.id, recipe_id: id, reason: String(body.reason || "").slice(0, 300) || null }], "user_id,recipe_id");
    const reports = await store.select("recipe_reports", { recipe_id: id }, { columns: "user_id" });
    const hide = reports.length >= userRecipes.REPORTS_TO_HIDE;
    if (hide) await store.update("user_recipes", { id }, { hidden: true });
    await loadCommunity(true);
    writeLog({ type: "user_recipe", event: "reported", reports: reports.length, hidden: hide });
    sendJson(res, 200, { ok: true, hidden: hide });
  } catch (err) {
    writeLog({ type: "data_error", step: "report_recipe", error: err.message });
    sendJson(res, 503, { error: NOT_SET_UP });
  }
}

// Admin: every shared recipe with how the check went and its reports; hide or show one
async function adminCommunity(req, res) {
  const body = req.method === "POST" ? await readBody(req) : null;
  try {
    if (body) {
      const id = String(body.id || "");
      await store.update("user_recipes", { id }, { hidden: !!body.hidden });
      // Showing it again clears the reports, so it isn't hidden by the next one
      if (!body.hidden) for (const r of await store.select("recipe_reports", { recipe_id: id })) await store.remove("recipe_reports", { user_id: r.user_id, recipe_id: id });
      await loadCommunity(true);
    }
    const rows = await store.select("user_recipes", { shared: true }, { order: "created_at", desc: true, limit: 500 });
    const reports = await store.select("recipe_reports", {}, { limit: 5000 }).catch(() => []);
    const stats = await loadRecipeStats();
    sendJson(res, 200, { recipes: rows.map((r) => ({
      id: r.id, name: r.name, createdAt: r.created_at, review: r.review_status, reviewNote: r.review_note, safetyNote: r.safety_note,
      hidden: !!r.hidden, public: userRecipes.isPublic(r), saves: (stats[r.id] || noStats).saves,
      reports: reports.filter((x) => x.recipe_id === r.id).map((x) => x.reason || "(no reason)"),
    })) });
  } catch (err) {
    writeLog({ type: "data_error", step: "admin_community", error: err.message });
    sendJson(res, 503, { error: NOT_SET_UP });
  }
}

async function deleteUserRecipe(req, res) {
  const user = requireUser(req, res);
  if (!user) return;
  const id = new URL(req.url, "http://localhost").searchParams.get("id") || "";
  try {
    const [existing] = await store.select("user_recipes", { id });
    if (!existing || existing.user_id !== user.id) return sendJson(res, 404, { error: "That recipe isn't yours to delete." });
    await store.remove("user_recipes", { id });
    await loadCommunity(true);
    writeLog({ type: "user_recipe", event: "deleted" });
    sendJson(res, 200, { ok: true });
  } catch (err) {
    writeLog({ type: "data_error", step: "delete_user_recipe", error: err.message });
    sendJson(res, 503, { error: NOT_SET_UP });
  }
}

/* Fetch a recipe page for the AI to read. Only public web addresses (never this server or a private
   network), at most 3 redirects, 10 seconds and 3 MB. */
async function fetchRecipePage(url) {
  let current = url;
  for (let hop = 0; hop < 4; hop++) {
    if (!userRecipes.isWebUrl(current)) throw new Error("That doesn't look like a web link.");
    const host = new URL(current).hostname.replace(/^\[|\]$/g, "");
    const addresses = await dns.promises.lookup(host, { all: true }).catch(() => []);
    if (!addresses.length) throw new Error("Couldn't find that website. Check the link.");
    if (addresses.some((a) => userRecipes.isPrivateAddress(a.address))) throw new Error("That link points to a private address.");
    const res = await fetch(current, { redirect: "manual", signal: AbortSignal.timeout(10_000), headers: { "User-Agent": "Mozilla/5.0 (compatible; FridgeFit recipe import)", Accept: "text/html" } });
    if (res.status >= 300 && res.status < 400 && res.headers.get("location")) { current = new URL(res.headers.get("location"), current).toString(); continue; }
    // Big recipe sites (Allrecipes and its sister sites, for example) refuse requests from cloud servers.
    // That's their choice, so we don't try to get around it: the app asks the person to paste the text.
    if ([401, 402, 403, 429, 451, 503].includes(res.status)) {
      throw Object.assign(new Error(`${new URL(current).hostname.replace(/^www\./, "")} doesn't let apps open its recipe pages.`), { pasteInstead: true });
    }
    if (!res.ok) throw new Error(`The website wouldn't open the page (error ${res.status}). Try a screenshot of the recipe instead.`);
    if (!/text\/html|application\/xhtml/i.test(res.headers.get("content-type") || "")) throw new Error("That link isn't a web page.");
    const reader = res.body.getReader();
    const chunks = [];
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > 3_000_000) { reader.cancel(); break; }
      chunks.push(value);
    }
    return { url: current, html: Buffer.concat(chunks).toString("utf8") };
  }
  throw new Error("That link redirects too many times.");
}

/* Recipes already in FridgeFit that look like the same dish as an import (same name, or most of the same
   ingredients), shown on the form before anything is saved. Code only, no AI: the AI check at sharing
   time still makes the final call. Never the person's own recipes, never ones hidden from them. */
async function similarToDraft(req, draft, body = {}) {
  try {
    const user = currentUser(req);
    const { recipe } = userRecipes.normalizeRecipe({ ...draft, ingredients: (draft.ingredients || []).map((i) => `${i.qty && i.qty !== "to taste" ? `${i.qty} ` : ""}${i.name}`) });
    if (!recipe) return {};
    const catalog = await loadCatalog().catch(() => []);
    const community = (await loadCommunity()).rows.filter((r) => userRecipes.isPublic(r));
    const found = userRecipes.duplicateCandidates(recipe, catalog.concat(community), { n: 2, minScore: 0.45, exceptUser: user && user.id });
    if (!found.length) return {};
    const rows = found.map((f) => catalog.find((r) => r.id === f.id) || userRecipes.toCatalogRow(community.find((r) => r.id === f.id), user && user.id));
    const ctx = rankContext(body);         // the app sends its usual context: kitchen, setup answers
    ctx.stats = await loadRecipeStats();
    await addTaste(ctx, user, rows);
    const out = withPredictions(rank.byIds(rows, ctx, rows.map((r) => r.id)), ctx);
    return { similar: found.map((f) => ({ id: f.id, name: f.name, score: f.score })), recipes: out.recipes };
  } catch (error) {
    writeLog({ type: "data_error", step: "similar_to_draft", error: error.message });
    return {};
  }
}

// "Add a recipe" → From a photo / From a link: the AI copies it; nothing is saved until the person reviews it
async function handleRecipeImport(req, res) {
  const config = readConfig();
  const body = await readBody(req, 15_000_000);
  const started = Date.now();
  let source;
  let sourceUrl = null;
  let imageUrl = null;
  try {
    if (body.url) {
      const page = await fetchRecipePage(String(body.url).trim().slice(0, 1000));
      sourceUrl = page.url;
      const { kind, text, image } = userRecipes.recipeTextFromHtml(page.html, 30000, page.url);
      imageUrl = image;
      if (text.trim().length < 80) throw Object.assign(new Error("Couldn't find a recipe on that page."), { pasteInstead: true });
      source = { url: page.url, text, kind };
    } else if (typeof body.text === "string" && body.text.trim()) {
      const pasted = body.text.trim().slice(0, 40000);
      if (pasted.length < 40) throw new Error("That's too short to be a recipe. Paste the whole recipe, ingredients and steps.");
      source = { pasted, kind: "pasted" };
      // Pasted after a link the site wouldn't open: keep the link as the credit
      if (userRecipes.isWebUrl(body.sourceUrl)) sourceUrl = String(body.sourceUrl).slice(0, 500);
    } else {
      // Up to 5 photos or screenshots of one recipe (older app versions send one as mediaType + data)
      const list = Array.isArray(body.images) ? body.images : [{ mediaType: body.mediaType, data: body.data }];
      const images = list.slice(0, 5).filter((im) => im && IMAGE_TYPES[im.mediaType] && typeof im.data === "string" && im.data.length)
        .map((im) => ({ mediaType: im.mediaType, data: im.data }));
      if (!images.length) return sendJson(res, 400, { error: "Send a link, some text or a photo of the recipe." });
      source = { images };
      // Screenshots of a page whose link the site wouldn't open: keep the link as the credit
      if (userRecipes.isWebUrl(body.sourceUrl)) sourceUrl = String(body.sourceUrl).slice(0, 500);
    }
  } catch (error) {
    writeLog({ type: "ai_error", step: "recipe_import", stage: "fetch", latencyMs: Date.now() - started, error: error.message, pasteInstead: !!error.pasteInstead });
    return sendJson(res, 422, { error: error.message, pasteInstead: !!error.pasteInstead });
  }
  try {
    const result = await importRecipe(source, config);
    const r = tidyAI(result.toolInput || {});
    const draft = r.found ? {
      name: r.name, cuisine: r.cuisine, minutes: r.totalMinutes || null, difficulty: r.difficulty, servings: r.servings || null,
      ingredients: (r.ingredients || []).map((i) => ({ qty: i.amount, name: i.name })), steps: r.steps || [], allergens: r.allergens || [],
      origin: source.images ? "photo" : source.pasted != null ? "text" : "link", sourceUrl, imageUrl,
    } : null;
    writeLog({ type: "ai_request", step: "recipe_import", from: source.images ? `photo (${source.images.length})` : source.pasted != null ? "pasted text" : `link (${source.kind})`, provider: config.provider, model: result.model,
      latencyMs: Date.now() - started, found: !!r.found, request: detail(JSON.parse(JSON.stringify(result.request, (k, v) => (k === "data" ? "[photo]" : v)))), output: detail(r), usage: result.usage });
    if (!draft || !draft.ingredients.length || !draft.steps.length) {
      return sendJson(res, 422, { error: r.problem || "Couldn't find a full recipe there (it needs ingredients and steps). Try another photo or link, or type it in." });
    }
    sendJson(res, 200, { draft, model: result.model, ...(await similarToDraft(req, draft, body)) });
  } catch (error) {
    const message = explainError(error);
    writeLog({ type: "ai_error", step: "recipe_import", model: config.model, latencyMs: Date.now() - started, error: message });
    sendJson(res, 502, { error: message });
  }
}

// "Get the photo from the recipe page" on a link recipe saved without one (for example, saved before
// link imports kept photos): reads the page again for its photo only. No AI, nothing saved here.
async function handleRecipePhoto(req, res) {
  if (!requireUser(req, res)) return;
  const body = await readBody(req);
  if (!userRecipes.isWebUrl(body.url)) return sendJson(res, 400, { error: "That recipe has no web link." });
  try {
    const page = await fetchRecipePage(String(body.url).trim().slice(0, 1000));
    const { image } = userRecipes.recipeTextFromHtml(page.html, 1000, page.url);
    writeLog({ type: "user_recipe", event: "photo_lookup", found: !!image });
    if (!image) return sendJson(res, 404, { error: "That recipe page doesn't have a photo FridgeFit can use." });
    sendJson(res, 200, { imageUrl: image });
  } catch (error) {
    sendJson(res, 422, { error: error.message });
  }
}

/* Safety net for text the AI writes that people see: no em/en dashes or exclamation marks
   (the prompts ask for this too). Receipt lines as printed ("raw") are left exactly as they were. */
function plainText(s) {
  return String(s)
    .replace(/(\d)\s*[–—]\s*(\d)/g, "$1 to $2")   // "3–5 days" → "3 to 5 days"
    .replace(/\s*—\s*/g, ", ")                          // em dash
    .replace(/\s+–\s+/g, ", ")                          // spaced en dash used like one
    .replace(/!+/g, ".")
    .replace(/\.{2,}/g, ".");
}
function tidyAI(value, key = "") {
  if (typeof value === "string") return key === "raw" ? value : plainText(value);
  if (Array.isArray(value)) return value.map((v) => tidyAI(v, key));
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, tidyAI(v, k)]));
  return value;
}

/* ------------------------- AI step: tonight's recipes ------------------------- */
// Code shortlists ~25 recipes from the catalog; the AI picks 3 of those and writes the reasons.
// Its picks are checked again in code: only shortlisted, allowed, different recipes survive,
// and any gap is filled from the shortlist in order.

// Every recommendation, with its context, as structured data (Assignment #2: "every recipe we
// recommend, logged with its context"). A cooked meal carries the same recId, so cook rate and
// precision@3 can be measured: meals with a recId ÷ impressions.
async function logImpression(req, { source, picks, ctx, model, explored }) {
  const user = currentUser(req);
  if (!store || !user) return null;
  const recId = crypto.randomUUID();
  const data = {
    recId, source, model: model || null, explored,
    recipes: picks.map((e, rank) => ({ id: e.recipe.id, rank, uses: e.match.uses.map((i) => i.name), urgencies: e.match.uses.map((i) => i.urgency) })),
    context: {
      day: new Date().getDay(), minutesTonight: ctx.minutesTonight,
      expiring: ctx.inventory.filter((i) => i.urgency === "urgent" || i.urgency === "soon").map((i) => i.name).slice(0, 20),
      inventoryCount: ctx.inventory.length, learnedSignals: ctx.learned.signals || 0,
    },
  };
  await logEvent(store, user, { type: "impression", message: `${source}: ${picks.map((e) => e.recipe.name).join(", ")}`, data })
    .catch((e) => writeLog({ type: "data_error", error: e.message }));
  return recId;
}

async function handleTonight(req, res) {
  const config = readConfig();
  const body = await readBody(req);
  const ctx = rankContext(body);
  ctx.global = await loadGlobalStats();
  ctx.stats = await loadRecipeStats();
  const started = Date.now();
  const tried = new Set([...(ctx.learned.triedRecipeIds || []), ...(ctx.liked.recipeIds || []), ...(ctx.disliked.recipeIds || [])]);
  let catalog;
  try {
    catalog = await loadCatalog();
    // Community recipes that passed the AI check (and the person's own) compete for tonight like any other
    const user = currentUser(req);
    if (user) catalog = catalog.concat(await communityFor(user));
    await addTaste(ctx, user, catalog);
  } catch (error) {
    return sendJson(res, 500, { error: "Couldn't load recipes. Try again in a moment." });
  }
  const list = rank.shortlist(catalog, ctx, 25);
  if (list.length < 3) return sendJson(res, 200, withPredictions({ ...rank.tonightFallback(catalog, ctx), model: null, note: "Not enough recipes to choose from." }, ctx));
  const input = {
    tonight: body.tonight || { minutesAvailable: ctx.minutesTonight },
    preferences: body.preferences || ctx.prefs,
    tasteAnswers: ctx.tasteAnswers,
    perishables: Array.isArray(body.perishables) ? body.perishables.slice(0, 100) : [],
    recentRatings: Array.isArray(body.recentRatings) ? body.recentRatings.slice(0, 10) : [],
    learnedFromThisUser: learnedForAI(ctx.learned),
    catalog: rank.forAI(list).map((r) => ({ ...r, newToUser: !tried.has(r.id) })),
  };
  try {
    const result = await pickTonightRecipes(input, config);
    const byId = new Map(list.map((e) => [e.recipe.id, e]));
    const chosen = [];
    const dropped = [];
    for (const p of result.picks) {
      const e = byId.get(p.recipeId);
      if (e && !chosen.some((c) => c.recipe.id === p.recipeId)) chosen.push({ ...e, reason: plainText(String(p.reason || "").trim()).slice(0, 160) || rank.reasonFor(e.match) });
      else dropped.push(p.recipeId);
    }
    for (const e of list) { if (chosen.length >= 3) break; if (!chosen.some((c) => c.recipe.id === e.recipe.id)) chosen.push(e); }
    // About 1 in 5 suggestions should be something they haven't tried (Assignment #2). Once they have
    // some history, keep at least one new recipe among the 3, taking the best-ranked new one.
    let explored = null;
    if (tried.size && chosen.slice(0, 3).every((c) => tried.has(c.recipe.id))) {
      const fresh = list.find((e) => !tried.has(e.recipe.id) && !chosen.some((c) => c.recipe.id === e.recipe.id));
      if (fresh) { chosen.splice(2, 0, fresh); explored = fresh.recipe.id; }
    }
    writeLog({
      type: "ai_request", step: "tonight_recipes", provider: config.provider, model: result.model,
      latencyMs: Date.now() - started, shortlisted: list.length, dropped,
      request: detail(result.request),
      output: detail({ picks: result.picks, stopReason: result.stopReason }),
      usage: result.usage,
    });
    const picks = chosen.slice(0, 3);
    const recId = await logImpression(req, { source: "tonight", picks, ctx, model: result.model, explored });
    sendJson(res, 200, withPredictions({
      results: picks.map((e) => ({ recipeId: e.recipe.id, reason: e.reason || rank.reasonFor(e.match) })),
      recipes: Object.fromEntries(picks.map((e) => [e.recipe.id, rank.forApp(e.recipe, e.match, e.reason || rank.reasonFor(e.match))])),
      model: result.model,
      guardrailRemoved: dropped,
      recId,
    }, ctx));
  } catch (error) {
    const message = explainError(error);
    writeLog({
      type: "ai_error", step: "tonight_recipes", provider: config.provider, model: config.model,
      latencyMs: Date.now() - started, error: message,
      output: detail(error.result ? { stopReason: error.result.stopReason, content: error.result.content } : null),
    });
    console.error(`AI error: ${message}`);
    // The shortlist is real, ranked recipes: show its top 3 with code-written reasons instead of failing
    const fallbackPicks = rank.shortlist(catalog, ctx, 3);
    const recId = await logImpression(req, { source: "tonight-fallback", picks: fallbackPicks, ctx, model: null, explored: null });
    sendJson(res, 200, withPredictions({ ...rank.tonightFallback(catalog, ctx), model: null, aiError: message, recId }, ctx));
  }
}

/* ------------------------- AI step: swaps for one ingredient ------------------------- */
// Allergies and dislikes are checked in code after the AI answers: anything that hits one is moved
// to `hidden` (the app says why it isn't offered) and never offered as a swap.
// Confirmed substitutes from the master ingredient list (lib/ingredients.js) come first, marked
// `confirmed`; the AI's ideas follow. If the AI can't answer, the confirmed ones are still offered.

async function handleSwaps(req, res) {
  const config = readConfig();
  const body = await readBody(req);
  const F = globalThis.FFFood;
  const prefs = body.prefs && typeof body.prefs === "object" ? body.prefs : {};
  const allergies = (Array.isArray(prefs.allergies) ? prefs.allergies : []).filter((a) => a !== "No allergies");
  const dislikes = (Array.isArray(prefs.dislikes) ? prefs.dislikes : []).filter((d) => d !== "No dislikes");
  const home = (Array.isArray(body.inventory) ? body.inventory : []).slice(0, 100).filter((i) => i && i.name);
  const ingredient = body.ingredient && typeof body.ingredient === "object" ? body.ingredient : {};
  if (!String(ingredient.name || "").trim()) return sendJson(res, 400, { error: "Which ingredient should we swap?" });
  const started = Date.now();
  const cap = (t) => (t ? t[0].toUpperCase() + t.slice(1) : t);
  const confirmed = F.substitutesFor(ingredient.name).map((x) => ({ name: cap(x.use), note: x.when ? `${x.note}, ${x.when}` : x.note, confirmed: true }));
  try {
    const result = await suggestSwaps({
      ingredient: { name: String(ingredient.name || "").slice(0, 100), amount: String(ingredient.qty || "").slice(0, 60) },
      recipe: { name: String(body.recipeName || "").slice(0, 200), otherIngredients: (Array.isArray(body.otherIngredients) ? body.otherIngredients : []).slice(0, 30).map((s) => String(s).slice(0, 80)) },
      atHome: home.map((i) => i.name),
      allergies, dislikes,
      diets: (Array.isArray(prefs.diets) ? prefs.diets : []).filter((d) => d !== "Low-carb"),
    }, config).catch((error) => {
      if (!confirmed.length) throw error;
      writeLog({ type: "ai_error", step: "swaps", model: config.model, latencyMs: Date.now() - started, error: explainError(error), fallback: "confirmed substitutes" });
      return { options: [], model: null, request: null, usage: null };
    });
    const allowed = [];
    const hidden = [];
    const fromAI = result.options.filter((o) => !confirmed.some((c) => F.sameFood(c.name, String(o.name || ""))));
    for (const o of [...confirmed, ...fromAI]) {
      const name = String(o.name || "").trim().slice(0, 80);
      if (!name) continue;
      const leaveOut = /^leave (it )?out$/i.test(name);
      const homeItem = o.confirmed ? home.find((i) => F.sameFood(i.name, name))
        : o.usesHomeItem ? home.find((i) => i.name.toLowerCase() === String(o.usesHomeItem).toLowerCase()) || home.find((i) => F.sameFood(i.name, name)) : null;
      const allergens = F.allergensFor(name);
      const pantry = o.confirmed ? F.isPantryStaple(name) : !!o.pantry;
      const option = { name: leaveOut ? "Leave it out" : name, note: plainText(String(o.note || "")).slice(0, 80), invId: homeItem ? homeItem.id : null, pantry: pantry && !homeItem, allergens, ...(o.confirmed ? { confirmed: true } : {}) };
      const blockedBy = allergies.filter((a) => F.allergyHits(a, [{ name, allergens }])).concat(dislikes.filter((d) => F.dislikeHits(d, [{ name }])))
        .concat((Array.isArray(prefs.diets) ? prefs.diets : []).filter((d) => F.dietBlocksFood(d, name)));
      if (!leaveOut && blockedBy.length) hidden.push({ ...option, allergens: blockedBy });
      else allowed.push(option);
    }
    if (!allowed.some((o) => o.name === "Leave it out")) allowed.push({ name: "Leave it out", note: "Skip it", invId: null, pantry: false, allergens: [] });
    writeLog({ type: "ai_request", step: "swaps", provider: config.provider, model: result.model, latencyMs: Date.now() - started,
      hiddenForAllergies: hidden.length, request: detail(result.request), output: detail(result.options), usage: result.usage });
    sendJson(res, 200, { options: allowed, hidden, model: result.model });
  } catch (error) {
    const message = explainError(error);
    writeLog({ type: "ai_error", step: "swaps", model: config.model, latencyMs: Date.now() - started, error: message });
    sendJson(res, 502, { error: friendlyError(error), detail: message });
  }
}

/* ------------------- AI step: recalibrate a recipe after a swap or left-out ingredient ------------------- */
// The app sends the recipe as it was, how many steps are done, and what changed. The AI rewrites the rest;
// code then checks no step still uses something the person doesn't have (lib/recalibrate.js), asks once
// more if one does, and refuses rather than show a wrong step. The app falls back to its code-only rewrite.
await import("./public/lib/recalibrate.js");

async function handleRecalibrate(req, res) {
  const config = readConfig();
  const body = await readBody(req);
  const F = globalThis.FFFood;
  const R = globalThis.FFRecalibrate;
  const str = (v, n) => String(v ?? "").slice(0, n);
  const recipe = body.recipe && typeof body.recipe === "object" ? body.recipe : {};
  const steps = (Array.isArray(recipe.steps) ? recipe.steps : []).slice(0, 40).map((x) => str(x, 600));
  const stepsDone = Math.max(0, Math.min(steps.length, parseInt(body.stepsDone, 10) || 0));
  const changes = (Array.isArray(body.changes) ? body.changes : []).slice(0, 10)
    .filter((c) => c && c.ingredient && ["left out", "swapped"].includes(c.change))
    .map((c) => ({ ingredient: str(c.ingredient, 100), change: c.change, ...(c.change === "swapped" ? { useInstead: str(c.useInstead, 100) } : {}) }));
  if (!steps.length || !changes.length) return sendJson(res, 400, { error: "Which recipe and which change?" });
  const prefs = body.prefs && typeof body.prefs === "object" ? body.prefs : {};
  const allergies = (Array.isArray(prefs.allergies) ? prefs.allergies : []).filter((a) => a !== "No allergies");
  const input = {
    recipe: {
      name: str(recipe.name, 200), cuisine: str(recipe.cuisine, 60), totalMinutes: parseInt(recipe.minutes, 10) || null, difficulty: str(recipe.difficulty, 20),
      ingredients: (Array.isArray(recipe.ingredients) ? recipe.ingredients : []).slice(0, 40).map((i) => ({ name: str(i && i.name, 100), amount: str(i && i.qty, 60) })),
      steps,
    },
    stepsAlreadyDone: stepsDone,
    changes,
    cookingSkill: str(prefs.skill, 30),
  };
  // What's wrong with an answer: a step that uses something they don't have, or a new allergen
  const problems = (remaining) => {
    const found = R.stepsUsing(remaining, changes).map((b) => `step "${b.step.slice(0, 80)}" still uses ${b.ingredient}`);
    for (const a of allergies) {
      if (remaining.some((t) => F.allergyHits(a, [{ name: t, allergens: F.allergensFor(t) }])) && !steps.some((t) => F.allergyHits(a, [{ name: t, allergens: F.allergensFor(t) }]))) {
        found.push(`a step now includes something with ${a}, which this person is allergic to`);
      }
    }
    if (!remaining.length && stepsDone < steps.length) found.push("there are no steps left; the dish still needs to be finished");
    return found;
  };
  const started = Date.now();
  let result;
  let fixNotes = [];
  try {
    for (let attempt = 1; attempt <= 2; attempt++) {
      result = await recalibrateRecipe(input, config, fixNotes);
      const remaining = (result.toolInput.remainingSteps || []).map((t) => plainText(String(t)).trim()).filter(Boolean).slice(0, 20);
      fixNotes = problems(remaining);
      writeLog({ type: "ai_request", step: "recalibrate", attempt, provider: config.provider, model: result.model, latencyMs: Date.now() - started,
        problems: fixNotes, request: detail(result.request), output: detail(result.toolInput), usage: result.usage });
      if (!fixNotes.length) {
        return sendJson(res, 200, {
          remainingSteps: remaining,
          minutes: Math.max(5, Math.min(600, parseInt(result.toolInput.totalMinutes, 10) || input.recipe.totalMinutes || 30)),
          difficulty: ["Easy", "Medium", "Hard"].includes(result.toolInput.difficulty) ? result.toolInput.difficulty : input.recipe.difficulty || "Medium",
          note: plainText(String(result.toolInput.note || "")).slice(0, 200),
          model: result.model, attempts: attempt,
        });
      }
    }
    sendJson(res, 502, { error: `The rewrite still had problems: ${fixNotes.join("; ")}` });
  } catch (error) {
    const message = explainError(error);
    writeLog({ type: "ai_error", step: "recalibrate", model: config.model, latencyMs: Date.now() - started, error: message });
    sendJson(res, 502, { error: friendlyError(error), detail: message });
  }
}

/* ------------------------- AI step: pasted receipt email ------------------------- */
// For everyone, no Gmail needed: the person pastes an order confirmation or e-receipt. The text is read
// once and not stored; hosted, it isn't logged either.

async function handleReceiptText(req, res) {
  const config = readConfig();
  const body = await readBody(req, 300_000);
  const text = String(body.text || "").replace(/\s+\n/g, "\n").trim().slice(0, 15000);
  if (text.length < 20) return sendJson(res, 400, { error: "Paste the whole email first. It looks too short to be a receipt." });
  const started = Date.now();
  try {
    const result = await readReceipt({ text, today: body.today, from: "(pasted by the user)", date: "(not given)", subject: "(pasted by the user)" }, config);
    writeLog({ type: "ai_request", step: "pasted_receipt", provider: config.provider, model: result.model, latencyMs: Date.now() - started,
      chars: text.length, lines: result.lines.length, request: detail(result.request),
      output: detail({ store: result.store, date: result.date, lines: result.lines, problem: result.problem }), usage: result.usage });
    sendJson(res, 200, { store: result.store, date: result.date, lines: result.lines, problem: result.problem, model: result.model });
  } catch (error) {
    const message = explainError(error);
    writeLog({ type: "ai_error", step: "pasted_receipt", model: config.photoModel || config.model, latencyMs: Date.now() - started, error: message });
    sendJson(res, 502, { error: friendlyError(error), detail: message });
  }
}

/* -------------------- AI steps that read a photo -------------------- */

// On a laptop the photo is saved to logs/images so you can see exactly what the AI looked at,
// and the log entry points to the file instead of storing the (large) image data.
async function handleImageStep(req, res, { step, prefix, run, toResponse }) {
  const config = readConfig();
  const body = await readBody(req, 15_000_000);
  if (step === "fridge_or_pantry_photo" && Array.isArray(body.photos)) return handlePhotoTiles(req, res, body);
  const ext = IMAGE_TYPES[body.mediaType];
  if (!ext || typeof body.data !== "string" || !body.data.length) {
    return sendJson(res, 400, { error: "Send a JPEG, PNG, WebP or GIF photo." });
  }
  let imageFile = null;
  const kb = Math.round((body.data.length * 3) / 4 / 1024);
  if (!ON_VERCEL) {
    fs.mkdirSync(IMAGE_DIR, { recursive: true });
    imageFile = `${prefix}-${new Date().toISOString().replace(/[:.]/g, "-")}${ext}`;
    fs.writeFileSync(path.join(IMAGE_DIR, imageFile), Buffer.from(body.data, "base64"));
  }
  const imageNote = imageFile ? `[photo saved to logs/images/${imageFile}, ${kb} KB]` : `[photo, ${kb} KB, not saved on the hosted version]`;
  const withoutImageData = (request) => JSON.parse(JSON.stringify(request, (key, value) => (key === "data" ? imageNote : value)));

  const started = Date.now();
  try {
    const g = body.grid;
    const grid = g && IMAGE_TYPES[g.mediaType] && typeof g.data === "string" && g.data.length && Number.isInteger(g.cols) && Number.isInteger(g.rows)
      && g.cols > 0 && g.cols <= 26 && g.rows > 0 && g.rows <= 26 ? { mediaType: g.mediaType, data: g.data, cols: g.cols, rows: g.rows } : null;
    const result = await run({ mediaType: body.mediaType, data: body.data, ...(grid ? { grid } : {}) }, config, body.today);
    const payload = toResponse(result);
    writeLog({
      type: "ai_request", step, provider: config.provider, model: result.model,
      latencyMs: Date.now() - started, imageFile,
      request: detail(withoutImageData(result.request)),
      output: detail({ ...payload, stopReason: result.stopReason, content: result.content }),
      confidence: "per item: high, medium or low (the model's own rating of what the item is, not a probability)",
      usage: result.usage,
    });
    sendJson(res, 200, { ...payload, model: result.model });
  } catch (error) {
    const message = explainError(error);
    writeLog({
      type: "ai_error", step, provider: config.provider, model: config.photoModel || config.model,
      latencyMs: Date.now() - started, imageFile, error: message,
      output: detail(error.result ? { stopReason: error.result.stopReason, content: error.result.content } : null),
    });
    console.error(`AI error: ${message}`);
    sendJson(res, 502, { error: friendlyError(error), detail: message });
  }
}

/* Fridge or pantry photos sent as close-up tiles (the app cuts them; see public/scan.js).
   Up to 6 photos in one go. Counts as one AI request against the daily limit. */
const MAX_SCAN_PHOTOS = 6;
const validImage = (im) => im && IMAGE_TYPES[im.mediaType] && typeof im.data === "string" && im.data.length > 0;
function cleanTile(t) {
  if (!validImage(t)) return null;
  const b = t.box || {};
  const box = [b.x, b.y, b.w, b.h].every(Number.isFinite) ? { x: b.x, y: b.y, w: b.w, h: b.h } : { x: 0, y: 0, w: 100, h: 100 };
  const g = t.grid;
  const grid = validImage(g) && Number.isInteger(g.cols) && Number.isInteger(g.rows) && g.cols > 0 && g.cols <= 26 && g.rows > 0 && g.rows <= 26
    ? { mediaType: g.mediaType, data: g.data, cols: g.cols, rows: g.rows } : null;
  return { mediaType: t.mediaType, data: t.data, box, ...(grid ? { grid } : {}) };
}

async function handlePhotoTiles(req, res, body) {
  const config = readConfig();
  const photos = (Array.isArray(body.photos) ? body.photos : []).slice(0, MAX_SCAN_PHOTOS)
    .map((p) => ({ tiles: (Array.isArray(p?.tiles) ? p.tiles : []).slice(0, tilePlan(1)).map(cleanTile).filter(Boolean) }))
    .filter((p) => p.tiles.length);
  if (!photos.length) return sendJson(res, 400, { error: "Send a JPEG, PNG, WebP or GIF photo." });
  const tileCount = photos.reduce((n, p) => n + p.tiles.length, 0);
  const kb = Math.round(photos.reduce((n, p) => n + p.tiles.reduce((m, t) => m + t.data.length, 0), 0) * 3 / 4 / 1024);
  let imageFile = null;
  if (!ON_VERCEL) {   // the first close-up, so the log page shows what the AI looked at
    fs.mkdirSync(IMAGE_DIR, { recursive: true });
    imageFile = `photo-${new Date().toISOString().replace(/[:.]/g, "-")}${IMAGE_TYPES[photos[0].tiles[0].mediaType]}`;
    fs.writeFileSync(path.join(IMAGE_DIR, imageFile), Buffer.from(photos[0].tiles[0].data, "base64"));
  }
  const started = Date.now();
  try {
    const scan = await detectPhotoTiles(photos, config, { deadlineMs: config.photoDeadlineMs ?? 9000 });
    const merged = mergeTiles(scan.done.map((d) => ({ photo: d.photo, box: photos[d.photo].tiles[d.n].box, items: d.result.items, unclear: d.result.unclear })));
    const problems = scan.done.map((d) => d.result.photoProblem).filter(Boolean);
    const payload = tidyAI({
      items: merged.items, unclear: merged.unclear,
      photoProblem: merged.items.length ? "" : problems[0] || "",
      tiles: { read: scan.done.length, total: scan.total },
    });
    const usage = scan.done.reduce((u, d) => ({ input_tokens: u.input_tokens + (d.result.usage?.input_tokens || 0), output_tokens: u.output_tokens + (d.result.usage?.output_tokens || 0) }), { input_tokens: 0, output_tokens: 0 });
    writeLog({
      type: "ai_request", step: "fridge_or_pantry_photo", provider: config.provider, model: scan.done[0].result.model,
      latencyMs: Date.now() - started, imageFile,
      request: detail({ photos: photos.length, tiles: tileCount, kb, note: "close-up tiles, sent in parallel", system: scan.done[0].result.request.system }),
      output: detail({ ...payload, perTile: scan.done.map((d) => ({ photo: d.photo + 1, tile: d.n + 1, ms: d.ms, items: d.result.items.map((i) => i.name) })),
        failed: scan.errors.map((e) => ({ photo: e.photo + 1, tile: e.n + 1, error: explainError(e.error) })), unfinished: scan.total - scan.done.length - scan.errors.length }),
      confidence: "per item: high, medium or low (the model's own rating of what the item is, not a probability)",
      usage,
    });
    sendJson(res, 200, { ...payload, model: scan.done[0].result.model });
  } catch (error) {
    const message = explainError(error);
    writeLog({ type: "ai_error", step: "fridge_or_pantry_photo", provider: config.provider, model: config.photoModel || config.model, latencyMs: Date.now() - started, imageFile, error: message });
    console.error(`AI error: ${message}`);
    sendJson(res, 502, { error: friendlyError(error), detail: message });
  }
}

const photoStep = {
  step: "fridge_or_pantry_photo",
  prefix: "photo",
  run: (image, config) => detectPhotoItems(image, config),
  toResponse: (r) => tidyAI({ items: r.items, unclear: r.unclear, photoProblem: r.photoProblem }),
};

const receiptStep = {
  step: "receipt_photo",
  prefix: "receipt",
  run: (image, config, today) => readReceipt({ image, today }, config),
  toResponse: (r) => tidyAI({ store: r.store, date: r.date, lines: r.lines, problem: r.problem }),
};

/* ------------------------------ Gmail ------------------------------ */
// Read-only access. The sign-in is kept in an encrypted, HTTP-only cookie in the user's browser,
// so it works the same on a laptop and on Vercel, and each person connects their own Gmail.

const GMAIL_SCOPE = "https://www.googleapis.com/auth/gmail.readonly";
const GMAIL_API = "https://gmail.googleapis.com/gmail/v1/users/me";
const GMAIL_COOKIE = "ff_gmail";
const STATE_COOKIE = "ff_oauth_state";
const DEFAULT_GMAIL_QUERY = 'newer_than:21d (receipt OR order OR "order confirmation" OR delivered OR "your order") ' +
  '(grocery OR groceries OR instacart OR "whole foods" OR "trader joe" OR "amazon fresh" OR jewel OR mariano OR kroger OR target OR walmart OR costco OR aldi)';

const gmailConfigured = () => !!(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET);
const redirectUri = (req) => `${siteOrigin(req)}/auth/google/callback`;
// Seals the session and Gmail cookies. Hosted, a real SESSION_SECRET is required: with a guessable
// key anyone could forge a session cookie. On a laptop a fixed fallback is fine.
const cookieKey = () => {
  const secret = (process.env.SESSION_SECRET || "").trim();
  if (ON_VERCEL && secret.length < 32) throw new Error("SESSION_SECRET must be set (32+ characters) in the Vercel environment variables.");
  return crypto.createHash("sha256").update(secret || "fridgefit-laptop-only").digest();
};

function seal(obj) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", cookieKey(), iv);
  const data = Buffer.concat([cipher.update(JSON.stringify(obj), "utf8"), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), data]).toString("base64url");
}

function unseal(text) {
  try {
    const raw = Buffer.from(text, "base64url");
    const decipher = crypto.createDecipheriv("aes-256-gcm", cookieKey(), raw.subarray(0, 12));
    decipher.setAuthTag(raw.subarray(12, 28));
    return JSON.parse(Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString("utf8"));
  } catch {
    return null;
  }
}

const readToken = (req) => (cookies(req)[GMAIL_COOKIE] ? unseal(cookies(req)[GMAIL_COOKIE]) : null);
const saveToken = (req, res, token) => addCookie(req, res, GMAIL_COOKIE, seal(token), 60 * 60 * 24 * 30);

async function googleToken(params) {
  const response = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: process.env.GOOGLE_CLIENT_ID, client_secret: process.env.GOOGLE_CLIENT_SECRET, ...params }),
  });
  const data = await response.json();
  if (!response.ok) throw new Error(`Google sign-in failed: ${data.error_description || data.error || response.status}`);
  return data;
}

// Returns a working access token, refreshing it (and updating the cookie) when it has expired
async function gmailAccessToken(req, res, session) {
  if (!session.token) throw new Error("Gmail isn't connected.");
  const token = session.token;
  if (token.access_token && token.expires_at > Date.now() + 60_000) return token.access_token;
  if (!token.refresh_token) throw new Error("Your Gmail sign-in expired. Connect Gmail again.");
  const data = await googleToken({ grant_type: "refresh_token", refresh_token: token.refresh_token });
  session.token = { ...token, access_token: data.access_token, expires_at: Date.now() + data.expires_in * 1000 };
  saveToken(req, res, session.token);
  return session.token.access_token;
}

async function gmailGet(req, res, session, apiPath) {
  const response = await fetch(`${GMAIL_API}${apiPath}`, { headers: { Authorization: `Bearer ${await gmailAccessToken(req, res, session)}` } });
  const data = await response.json();
  if (!response.ok) throw new Error(`Gmail error ${response.status}: ${data.error?.message || "unknown"}`);
  return data;
}

const messageText = gmailMessageText;   // lib/mail.js

// Gmail is an invite-only beta until Google verifies the app. People request access in the app; the
// admin adds their Gmail in Google Cloud (Google has no API for that) and approves them on the admin page.
// GMAIL_BETA_EMAILS (comma-separated sign-in emails) still works as a manual override. On a laptop, it's always on.
const emailList = (v) => String(v || "").toLowerCase().split(/[\s,;]+/).filter(Boolean);
const isAdmin = (user) => !!user && !user.local && emailList(process.env.ADMIN_EMAILS).includes(String(user.email).toLowerCase());

async function gmailAllowed(req) {
  if (LOCAL_MODE) return true;
  const user = currentUser(req);
  if (!user) return false;
  if (emailList(process.env.GMAIL_BETA_EMAILS).includes(String(user.email).toLowerCase())) return true;
  if (!store) return false;
  const access = await gmailAccess(store, user).catch(() => null);
  return !!access && access.status === "approved";
}

async function gmailStatus(req) {
  const token = readToken(req);
  const user = currentUser(req);
  const request = user && store && !LOCAL_MODE ? await gmailAccess(store, user).catch(() => null) : null;
  return { configured: gmailConfigured(), allowed: await gmailAllowed(req), request, connected: !!token, email: token?.email || "" };
}

async function startGmailAuth(req, res) {
  if (!gmailConfigured()) return sendHtml(res, 400, "<p>Gmail isn't set up yet. Add GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET (see the README), then restart the app.</p>");
  if (!(await gmailAllowed(req))) return sendHtml(res, 403, "<p>Gmail is in an invite-only beta for now. You can still snap a receipt or paste a receipt email.</p>");
  const state = crypto.randomBytes(16).toString("hex");
  addCookie(req, res, STATE_COOKIE, state, 600);
  const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  url.search = new URLSearchParams({
    client_id: process.env.GOOGLE_CLIENT_ID,
    redirect_uri: redirectUri(req),
    response_type: "code",
    scope: GMAIL_SCOPE,
    access_type: "offline",
    prompt: "consent",
    state,
  }).toString();
  res.statusCode = 302;
  res.setHeader("Location", url.toString());
  res.end();
}

const authPage = (title, text, ok) => `<!doctype html><meta charset="utf-8"><title>${title}</title>
<body style="font:16px system-ui,sans-serif;padding:32px;max-width:520px"><h2>${title}</h2><p>${text}</p>
<script>if (${ok} && window.opener) { window.opener.postMessage({ type: "gmail-connected" }, location.origin); setTimeout(() => window.close(), 900); }</script>`;

async function finishGmailAuth(req, res) {
  const params = new URL(req.url, "http://localhost").searchParams;
  const expected = cookies(req)[STATE_COOKIE];
  addCookie(req, res, STATE_COOKIE, "", 0);
  if (params.get("error")) return sendHtml(res, 400, authPage("Gmail not connected", `Google said: ${params.get("error")}. You can close this window.`, false));
  if (!expected || params.get("state") !== expected) return sendHtml(res, 400, authPage("Gmail not connected", "This sign-in link expired. Close this window and try again.", false));
  // The admin connecting FridgeFit's own receipts inbox comes back through the same address
  if (expected.startsWith("inbox:")) return await finishInboxAuth(req, res, params);
  try {
    const data = await googleToken({ grant_type: "authorization_code", code: params.get("code"), redirect_uri: redirectUri(req) });
    const session = { token: { access_token: data.access_token, refresh_token: data.refresh_token, expires_at: Date.now() + data.expires_in * 1000 } };
    const profile = await gmailGet(req, res, session, "/profile");
    session.token.email = profile.emailAddress;
    saveToken(req, res, session.token);
    writeLog({ type: "gmail", event: "connected" });
    sendHtml(res, 200, authPage("Gmail connected", "You can close this window and go back to FridgeFit.", true));
  } catch (error) {
    sendHtml(res, 500, authPage("Gmail not connected", error.message, false));
  }
}

/* ------------------------------ reading receipt emails with the AI ------------------------------ */
// Shared by the forwarding inbox and Outlook: each email's text goes to readReceipt, in parallel so a scan
// stays fast (and inside Vercel's time limit). Hosted, only metadata is logged.
async function readReceiptEmails(emails, config, today, step) {
  return Promise.all(emails.map(async (e) => {
    const started = Date.now();
    const meta = { id: e.id, subject: e.subject, from: e.from, date: e.date };
    try {
      const result = await readReceipt({ text: e.text, today, ...meta }, config);
      writeLog({ type: "ai_request", step, provider: config.provider, model: result.model, latencyMs: Date.now() - started,
        email: detail(meta), request: detail(result.request), output: detail({ store: result.store, lines: result.lines, problem: result.problem }), usage: result.usage });
      return { ...meta, store: result.store, purchaseDate: result.date, lines: result.lines, problem: result.problem };
    } catch (error) {
      const message = explainError(error);
      writeLog({ type: "ai_error", step, model: config.model, latencyMs: Date.now() - started, error: message });
      return { ...meta, lines: [], error: message };
    }
  }));
}

/* ------------------------------ forwarding inbox ------------------------------ */
// FridgeFit's own Gmail address (FORWARD_INBOX_ADDRESS) receives receipts people forward. Only that one
// mailbox is ever connected, by the admin, so Google's 100-tester limit doesn't apply to the people
// forwarding. Its sign-in is sealed with SESSION_SECRET and kept in app_settings.
// In Google's "Testing" mode the inbox's sign-in lasts 7 days; the admin page says when to reconnect.

const INBOX_KEY = "forward_inbox_token";
const inboxAddress = () => String(process.env.FORWARD_INBOX_ADDRESS || "").trim().toLowerCase();
const forwardConfigured = () => !!(inboxAddress() && gmailConfigured() && store);

async function startInboxAuth(req, res) {
  if (!isAdmin(currentUser(req))) return sendHtml(res, 404, "Not found");
  if (!forwardConfigured()) return sendHtml(res, 400, "<p>Set FORWARD_INBOX_ADDRESS and the Google client keys first (see the README).</p>");
  const state = `inbox:${crypto.randomBytes(16).toString("hex")}`;
  addCookie(req, res, STATE_COOKIE, state, 600);
  const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  url.search = new URLSearchParams({ client_id: process.env.GOOGLE_CLIENT_ID, redirect_uri: redirectUri(req), response_type: "code",
    scope: GMAIL_SCOPE, access_type: "offline", prompt: "consent", login_hint: inboxAddress(), state }).toString();
  redirect(res, url.toString());
}

async function finishInboxAuth(req, res, params) {
  if (!isAdmin(currentUser(req))) return sendHtml(res, 403, authPage("Inbox not connected", "Only an admin can connect the receipts inbox.", false));
  try {
    const data = await googleToken({ grant_type: "authorization_code", code: params.get("code"), redirect_uri: redirectUri(req) });
    const profile = await (await fetch(`${GMAIL_API}/profile`, { headers: { Authorization: `Bearer ${data.access_token}` } })).json();
    if (String(profile.emailAddress || "").toLowerCase() !== inboxAddress()) {
      return sendHtml(res, 400, authPage("Wrong account", `You signed in as ${escapeText(profile.emailAddress || "?")}. Sign in as ${escapeText(inboxAddress())}, the receipts inbox.`, false));
    }
    await setSetting(store, INBOX_KEY, seal({ access_token: data.access_token, refresh_token: data.refresh_token, expires_at: Date.now() + data.expires_in * 1000, connected_at: Date.now() }));
    writeLog({ type: "forward", event: "inbox_connected" });
    sendHtml(res, 200, authPage("Receipts inbox connected", "You can close this window.", true));
  } catch (error) {
    sendHtml(res, 500, authPage("Inbox not connected", escapeText(error.message), false));
  }
}

const escapeText = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

async function inboxToken() {
  const raw = await getSetting(store, INBOX_KEY);
  const token = raw ? unseal(raw) : null;
  if (!token) throw Object.assign(new Error("The receipts inbox isn't connected yet."), { inbox: "not-connected" });
  if (token.access_token && token.expires_at > Date.now() + 60_000) return token.access_token;
  try {
    const data = await googleToken({ grant_type: "refresh_token", refresh_token: token.refresh_token });
    await setSetting(store, INBOX_KEY, seal({ ...token, access_token: data.access_token, expires_at: Date.now() + data.expires_in * 1000 }));
    return data.access_token;
  } catch {
    throw Object.assign(new Error("The receipts inbox needs reconnecting."), { inbox: "expired" });
  }
}

async function inboxGet(apiPath, token) {
  const response = await fetch(`${GMAIL_API}${apiPath}`, { headers: { Authorization: `Bearer ${token}` } });
  const data = await response.json();
  if (!response.ok) throw new Error(`Inbox error ${response.status}: ${data.error?.message || "unknown"}`);
  return data;
}

const META_HEADERS = ["From", "Subject", "Date", "X-Forwarded-For", "Resent-From", "X-Original-From", "Sender", "Authentication-Results"]
  .map((h) => `metadataHeaders=${encodeURIComponent(h)}`).join("&");

// Recent inbox emails nobody has been given yet, with just their headers
async function unseenInboxMessages(token) {
  const list = await inboxGet(`/messages?q=${encodeURIComponent("newer_than:30d")}&maxResults=60`, token);
  const seen = await seenMessageIds(store);
  const ids = (list.messages || []).map((m) => m.id).filter((id) => !seen.has(id));
  return Promise.all(ids.map((id) => inboxGet(`/messages/${id}?format=metadata&${META_HEADERS}`, token)));
}

// Confirms added addresses: an email from that address, really sent by it (Gmail's DMARC check passes),
// with the code from the app in the subject.
async function confirmSenders(messages, senders) {
  const confirmed = [];
  for (const m of messages) {
    const code = senderCodeIn(m);
    if (!code) continue;
    const from = addressesIn(gmailHeader(m, "From"))[0];
    const s = from && senders.get(from);
    if (s && !s.verified && s.code === code && fromIsAuthentic(m)) {
      await verifySender(store, from);
      s.verified = true;
      await markSeen(store, s.userId, [m.id]);
      confirmed.push(from);
    }
  }
  return confirmed;
}

async function forwardStatus(req, res) {
  const user = requireUser(req, res);
  if (!user) return;
  if (!forwardConfigured()) return sendJson(res, 200, { available: false });
  const raw = await getSetting(store, INBOX_KEY).catch(() => null);
  const token = raw ? unseal(raw) : null;
  sendJson(res, 200, {
    available: !!token,
    address: inboxAddress(),
    senders: await listSenders(store, user),
    ...(isAdmin(user) ? { admin: { connected: !!token, connectedAt: token?.connected_at || null } } : {}),
  });
}

async function handleForwardScan(req, res) {
  const user = requireUser(req, res);
  if (!user) return;
  const config = readConfig();
  const body = await readBody(req).catch(() => ({}));
  try {
    const token = await inboxToken();
    const messages = await unseenInboxMessages(token);
    const senders = await senderMap(store);
    const confirmed = await confirmSenders(messages, senders);
    const mine = messages.filter((m) => ownerOf(m, senders, inboxAddress()) === user.id && !senderCodeIn(m) && !gmailForwardingConfirmation(m))
      .sort((a, b) => Number(b.internalDate) - Number(a.internalDate))
      .slice(0, config.gmailMaxEmails || 5);
    const full = await Promise.all(mine.map((m) => inboxGet(`/messages/${m.id}?format=full`, token)));
    const emails = await readReceiptEmails(full.map((m) => ({ id: m.id, subject: gmailHeader(m, "Subject"), from: gmailHeader(m, "From"), date: gmailHeader(m, "Date"), text: messageText(m) })),
      config, body.today, "forwarded_receipt");
    await markSeen(store, user.id, mine.map((m) => m.id));
    writeLog({ type: "forward", event: "scan", unseen: messages.length, mine: mine.length, confirmedSenders: confirmed.length });
    sendJson(res, 200, { emails, confirmed: confirmed.filter((a) => senders.get(a)?.userId === user.id) });
  } catch (error) {
    writeLog({ type: "forward", event: "error", error: error.message });
    sendJson(res, error.inbox ? 503 : 502, { error: error.inbox ? "Forwarded receipts can't be read right now. Try again later, or paste the email instead." : error.message, inbox: error.inbox || null });
  }
}

// When someone sets up automatic forwarding in Gmail, Gmail emails the inbox a confirmation code.
// This finds it for them, but only for an address they've proven is theirs.
async function forwardGmailCode(req, res) {
  const user = requireUser(req, res);
  if (!user) return;
  try {
    const mine = new Set((await listSenders(store, user)).filter((s) => s.verified).map((s) => s.email));
    const token = await inboxToken();
    const list = await inboxGet(`/messages?q=${encodeURIComponent("from:forwarding-noreply@google.com newer_than:2d")}&maxResults=20`, token);
    for (const { id } of list.messages || []) {
      const m = await inboxGet(`/messages/${id}?format=metadata&${META_HEADERS}`, token);
      const c = gmailForwardingConfirmation(m);
      if (c && mine.has(c.forAddress)) return sendJson(res, 200, { code: c.code, forAddress: c.forAddress });
    }
    sendJson(res, 404, { error: "No confirmation code yet. In Gmail, add the forwarding address first, then try again in a minute." });
  } catch (error) {
    sendJson(res, 502, { error: error.inbox ? "The receipts inbox can't be read right now. Try again later." : error.message });
  }
}

/* ------------------------------ Outlook connect ------------------------------ */
// Read-only (Mail.Read) through Microsoft's sign-in. Microsoft doesn't cap testers the way Google does, so
// it's open to everyone. Personal Outlook/Hotmail accounts work; some work or school accounts may be blocked
// by their IT. The sign-in is kept in an encrypted, HTTP-only cookie, like Gmail's.

const OUTLOOK_COOKIE = "ff_outlook";
const OUTLOOK_STATE = "ff_outlook_state";
const outlookConfigured = () => !!(process.env.MS_CLIENT_ID && process.env.MS_CLIENT_SECRET);
const outlookRedirect = (req) => `${siteOrigin(req)}/auth/outlook/callback`;
const readOutlook = (req) => (cookies(req)[OUTLOOK_COOKIE] ? unseal(cookies(req)[OUTLOOK_COOKIE]) : null);
const saveOutlook = (req, res, token) => addCookie(req, res, OUTLOOK_COOKIE, seal(token), 60 * 60 * 24 * 90);

async function msToken(req, params) {
  const response = await fetch(OUTLOOK_TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: process.env.MS_CLIENT_ID, client_secret: process.env.MS_CLIENT_SECRET, redirect_uri: outlookRedirect(req), scope: OUTLOOK_SCOPES, ...params }),
  });
  const data = await response.json();
  if (!response.ok) throw new Error(`Microsoft sign-in failed: ${data.error_description?.split("\r\n")[0] || data.error || response.status}`);
  return data;
}

const outlookPage = (title, text, ok) => `<!doctype html><meta charset="utf-8"><title>${title}</title>
<body style="font:16px system-ui,sans-serif;padding:32px;max-width:520px"><h2>${title}</h2><p>${text}</p>
<script>if (${ok} && window.opener) { window.opener.postMessage({ type: "outlook-connected" }, location.origin); setTimeout(() => window.close(), 900); }</script>`;

function startOutlookAuth(req, res) {
  if (!outlookConfigured()) return sendHtml(res, 400, "<p>Outlook isn't set up yet (MS_CLIENT_ID and MS_CLIENT_SECRET, see the README).</p>");
  if (!currentUser(req)) return sendHtml(res, 401, "<p>Sign in to FridgeFit first.</p>");
  const state = crypto.randomBytes(16).toString("hex");
  addCookie(req, res, OUTLOOK_STATE, state, 600);
  redirect(res, outlookAuthorizeUrl({ clientId: process.env.MS_CLIENT_ID, redirectUri: outlookRedirect(req), state }));
}

async function finishOutlookAuth(req, res) {
  const params = new URL(req.url, "http://localhost").searchParams;
  const expected = cookies(req)[OUTLOOK_STATE];
  addCookie(req, res, OUTLOOK_STATE, "", 0);
  if (params.get("error")) return sendHtml(res, 400, outlookPage("Outlook not connected", `Microsoft said: ${escapeText(params.get("error_description") || params.get("error"))}. Work or school accounts may need their IT's approval; a personal Outlook account works.`, false));
  if (!expected || params.get("state") !== expected) return sendHtml(res, 400, outlookPage("Outlook not connected", "This sign-in link expired. Close this window and try again.", false));
  try {
    const data = await msToken(req, { grant_type: "authorization_code", code: params.get("code") });
    const me = await (await fetch("https://graph.microsoft.com/v1.0/me?$select=mail,userPrincipalName", { headers: { Authorization: `Bearer ${data.access_token}` } })).json();
    saveOutlook(req, res, { access_token: data.access_token, refresh_token: data.refresh_token, expires_at: Date.now() + data.expires_in * 1000, email: me.mail || me.userPrincipalName || "" });
    writeLog({ type: "outlook", event: "connected" });
    sendHtml(res, 200, outlookPage("Outlook connected", "You can close this window and go back to FridgeFit.", true));
  } catch (error) {
    sendHtml(res, 500, outlookPage("Outlook not connected", escapeText(error.message), false));
  }
}

async function outlookAccessToken(req, res) {
  const token = readOutlook(req);
  if (!token) throw new Error("Outlook isn't connected.");
  if (token.access_token && token.expires_at > Date.now() + 60_000) return token.access_token;
  if (!token.refresh_token) throw new Error("Your Outlook sign-in expired. Connect Outlook again.");
  const data = await msToken(req, { grant_type: "refresh_token", refresh_token: token.refresh_token });
  saveOutlook(req, res, { ...token, access_token: data.access_token, refresh_token: data.refresh_token || token.refresh_token, expires_at: Date.now() + data.expires_in * 1000 });
  return data.access_token;
}

async function handleOutlookScan(req, res) {
  const config = readConfig();
  const body = await readBody(req).catch(() => ({}));
  try {
    const token = await outlookAccessToken(req, res);
    const headers = { Authorization: `Bearer ${token}`, Prefer: 'outlook.body-content-type="text"' };
    // Broad search, then filter to grocery receipts from the last 3 weeks in code (lib/mail.js)
    const search = encodeURIComponent('"receipt OR order OR delivered OR purchase"');
    const select = "id,subject,from,receivedDateTime,bodyPreview";
    const list = await (await fetch(`https://graph.microsoft.com/v1.0/me/messages?$search=${search}&$top=50&$select=${select}`, { headers })).json();
    if (list.error) throw new Error(`Outlook error: ${list.error.message}`);
    const picked = pickOutlookReceipts(list.value || [], { max: config.gmailMaxEmails || 5 });
    const full = await Promise.all(picked.map(async (m) => (await fetch(`https://graph.microsoft.com/v1.0/me/messages/${encodeURIComponent(m.id)}?$select=id,subject,from,receivedDateTime,body,bodyPreview`, { headers })).json()));
    const emails = await readReceiptEmails(full.filter((m) => !m.error).map((m) => ({
      id: m.id, subject: m.subject || "", from: `${m.from?.emailAddress?.name || ""} <${m.from?.emailAddress?.address || ""}>`, date: m.receivedDateTime || "", text: outlookMessageText(m),
    })), config, body.today, "outlook_receipt");
    writeLog({ type: "outlook", event: "scan", searched: (list.value || []).length, picked: picked.length });
    sendJson(res, 200, { emails });
  } catch (error) {
    writeLog({ type: "outlook", event: "error", error: error.message });
    sendJson(res, 502, { error: error.message });
  }
}

function outlookStatus(req) {
  const token = readOutlook(req);
  return { configured: outlookConfigured(), connected: !!token, email: token?.email || "" };
}

function disconnectOutlook(req, res) {
  addCookie(req, res, OUTLOOK_COOKIE, "", 0);
  writeLog({ type: "outlook", event: "disconnected" });
  sendJson(res, 200, { configured: outlookConfigured(), connected: false, email: "" });
}

async function handleGmailScan(req, res) {
  const config = readConfig();
  const body = await readBody(req).catch(() => ({}));
  const query = config.gmailQuery || DEFAULT_GMAIL_QUERY;
  const max = config.gmailMaxEmails || 5;
  const session = { token: readToken(req) };
  try {
    const list = await gmailGet(req, res, session, `/messages?q=${encodeURIComponent(query)}&maxResults=${max}`);
    const ids = (list.messages || []).map((m) => m.id);
    writeLog({ type: "gmail", event: "search", query: detail(query), found: ids.length });
    // Read the emails at the same time, so the scan stays fast (and inside Vercel's time limit)
    const emails = await Promise.all(ids.map(async (id) => {
      const message = await gmailGet(req, res, session, `/messages/${id}?format=full`);
      const header = (name) => (message.payload.headers || []).find((h) => h.name.toLowerCase() === name)?.value || "";
      const meta = { id, subject: header("subject"), from: header("from"), date: header("date") };
      const started = Date.now();
      try {
        const result = await readReceipt({ text: messageText(message), today: body.today, ...meta }, config);
        writeLog({
          type: "ai_request", step: "email_receipt", provider: config.provider, model: result.model,
          latencyMs: Date.now() - started, email: detail(meta),
          request: detail(result.request),
          output: detail({ store: result.store, date: result.date, lines: result.lines, problem: result.problem, stopReason: result.stopReason }),
          confidence: "per item: high, medium or low (the model's own rating of what the item is, not a probability)",
          usage: result.usage,
        });
        return { ...meta, store: result.store, purchaseDate: result.date, lines: result.lines, problem: result.problem };
      } catch (error) {
        const message = explainError(error);
        writeLog({ type: "ai_error", step: "email_receipt", model: config.model, latencyMs: Date.now() - started, email: detail(meta), error: message });
        return { ...meta, lines: [], error: message };
      }
    }));
    sendJson(res, 200, { query, emails });
  } catch (error) {
    writeLog({ type: "gmail", event: "error", error: error.message });
    sendJson(res, 502, { error: error.message });
  }
}

async function disconnectGmail(req, res) {
  const token = readToken(req);
  if (token?.refresh_token || token?.access_token) {
    await fetch(`https://oauth2.googleapis.com/revoke?token=${encodeURIComponent(token.refresh_token || token.access_token)}`, { method: "POST" }).catch(() => {});
  }
  addCookie(req, res, GMAIL_COOKIE, "", 0);
  writeLog({ type: "gmail", event: "disconnected" });
  sendJson(res, 200, { configured: gmailConfigured(), connected: false, email: "" });
}

/* ------------------------------ files and log page ------------------------------ */

function serveLogImage(req, res) {
  const name = path.basename(decodeURIComponent(new URL(req.url, "http://localhost").pathname));
  const file = path.join(IMAGE_DIR, name);
  if (!fs.existsSync(file)) { res.statusCode = 404; return res.end("Not found"); }
  const type = Object.keys(IMAGE_TYPES).find((t) => IMAGE_TYPES[t] === path.extname(file)) || "application/octet-stream";
  res.setHeader("Content-Type", type);
  fs.createReadStream(file).pipe(res);
}

const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".png": "image/png", ".svg": "image/svg+xml", ".ico": "image/x-icon", ".webmanifest": "application/manifest+json", ".json": "application/json" };

function serveStatic(req, res) {
  const urlPath = decodeURIComponent(new URL(req.url, "http://localhost").pathname);
  const file = path.normalize(path.join(PUBLIC_DIR, urlPath === "/" ? "index.html" : urlPath));
  if (!file.startsWith(PUBLIC_DIR) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    res.statusCode = 404;
    res.setHeader("Content-Type", "text/plain");
    return res.end("Not found");
  }
  res.setHeader("Content-Type", (TYPES[path.extname(file)] || "application/octet-stream") + "; charset=utf-8");
  fs.createReadStream(file).pipe(res);
}

// A readable view of the log at http://localhost:3000/log (newest first)
function serveLogPage(res) {
  if (ON_VERCEL) {
    return sendHtml(res, 200, `<!doctype html><meta charset="utf-8"><title>FridgeFit log</title>
<body style="font:15px system-ui,sans-serif;margin:24px;max-width:640px"><h1>FridgeFit log</h1>
<p>On the hosted version, every AI request is written to the Vercel logs instead of a file. Open your project in the Vercel dashboard and go to the <b>Logs</b> tab. Each entry is one JSON line with the request, the answer, timing and tokens.</p>
<p>Photos aren't saved on the hosted version. Run the app on your laptop to keep them next to the log.</p>`);
  }
  const lines = fs.existsSync(LOG_FILE) ? fs.readFileSync(LOG_FILE, "utf8").trim().split("\n").filter(Boolean) : [];
  const esc = (s) => String(s).replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c]));
  const items = lines.slice(-300).reverse().map((line) => {
    let e; try { e = JSON.parse(line); } catch { return ""; }
    const title = e.type === "ui_event"
      ? `${esc(e.event)} · ${esc(e.message || "")}`
      : `${e.type} · ${e.step || e.event || ""} · ${e.model || ""}${e.email ? " · " + esc(e.email.subject || "") : ""}${e.error ? " · " + esc(e.error) : ""}`;
    const photo = e.imageFile ? `<p><img src="/log-images/${encodeURIComponent(e.imageFile)}" style="max-width:320px;border-radius:8px"></p>` : "";
    const body = e.type === "ui_event" ? "" : `${photo}<pre>${esc(JSON.stringify(e, null, 2))}</pre>`;
    return `<details class="${e.type}"><summary><span>${e.time}</span> ${title}</summary>${body}</details>`;
  }).join("");
  sendHtml(res, 200, `<!doctype html><meta charset="utf-8"><title>FridgeFit log</title>
<style>body{font:14px system-ui,sans-serif;margin:24px;max-width:1100px}summary{cursor:pointer;padding:6px 0}
summary span{color:#777;font-size:12px;margin-right:8px}details{border-bottom:1px solid #eee}
.ai_request summary{color:#1b5e20;font-weight:600}.ai_error summary{color:#b71c1c;font-weight:600}.gmail summary{color:#0d47a1}
pre{background:#f6f6f6;padding:12px;overflow:auto;font-size:12px;white-space:pre-wrap}</style>
<h1>FridgeFit log</h1><p>${lines.length} entries, newest first. File: logs/ai-log.jsonl. <a href="/log">Refresh</a></p>${items || "<p>No entries yet.</p>"}`);
}

/* ------------------------------ sign-in ------------------------------ */

const callbackUrl = (req) => `${siteOrigin(req)}/auth/callback`;
const validEmail = (e) => /^[^\s@]{1,64}@[^\s@]{1,255}\.[^\s@]{2,}$/.test(e);

function redirect(res, location) {
  res.statusCode = 302;
  res.setHeader("Location", location);
  res.end();
}

const signInPage = (title, text) => `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title}</title><body style="font:16px system-ui,sans-serif;padding:32px;max-width:520px;margin:auto"><h2>${title}</h2><p>${text}</p>
<p><a href="/">Back to FridgeFit</a></p>`;

function requireAccounts(res) {
  if (LOCAL_MODE || (store && authConfigured())) return true;
  sendJson(res, 503, { error: "Accounts aren't set up on this server yet (Supabase keys are missing)." });
  return false;
}

function startProviderSignIn(req, res, provider) {
  if (!requireAccounts(res)) return;
  const { verifier, challenge } = pkcePair();
  addCookie(req, res, PKCE_COOKIE, seal({ verifier, exp: Date.now() + 600_000 }), 600);
  redirect(res, providerAuthorizeUrl({ provider, redirectTo: callbackUrl(req), challenge }));
}

async function startEmailSignIn(req, res) {
  if (!requireAccounts(res)) return;
  const email = String((await readBody(req)).email || "").trim().toLowerCase();
  if (!validEmail(email)) return sendJson(res, 400, { error: "That doesn't look like an email address." });
  const { verifier, challenge } = pkcePair();
  try {
    await sendEmailSignIn({ email, redirectTo: callbackUrl(req), challenge });
    addCookie(req, res, PKCE_COOKIE, seal({ verifier, exp: Date.now() + 3_600_000 }), 3600);
    writeLog({ type: "auth", event: "email_sent" });
    sendJson(res, 200, { ok: true });
  } catch (error) {
    writeLog({ type: "auth", event: "email_error", error: error.message });
    sendJson(res, error.status === 429 ? 429 : 400, { error: explainAuthError(error) });
  }
}

async function verifyEmailSignIn(req, res) {
  if (!requireAccounts(res)) return;
  const body = await readBody(req);
  const email = String(body.email || "").trim().toLowerCase();
  const code = String(body.code || "").replace(/\s+/g, "");
  if (!validEmail(email) || !/^\d{6,10}$/.test(code)) return sendJson(res, 400, { error: "Type the code from the email (digits only)." });
  try {
    const user = await verifyEmailCode({ email, token: code });
    startSession(req, res, user);
    addCookie(req, res, PKCE_COOKIE, "", 0);
    writeLog({ type: "auth", event: "signed_in", provider: "email_code" });
    sendJson(res, 200, { ok: true, user: { email: user.email } });
  } catch (error) {
    sendJson(res, 400, { error: explainAuthError(error) });
  }
}

// Google and the email link both come back here with ?code=
async function finishSignIn(req, res) {
  const params = new URL(req.url, "http://localhost").searchParams;
  const pkce = cookies(req)[PKCE_COOKIE] ? unseal(cookies(req)[PKCE_COOKIE]) : null;
  addCookie(req, res, PKCE_COOKIE, "", 0);
  if (params.get("error")) {
    return sendHtml(res, 400, signInPage("Not signed in", `The sign-in was cancelled or failed (${String(params.get("error_description") || params.get("error")).slice(0, 200)}). Try again.`));
  }
  if (!params.get("code")) return redirect(res, "/");
  if (!pkce || pkce.exp < Date.now()) {
    return sendHtml(res, 400, signInPage("Almost there",
      "This link was opened on a different device or browser from the one you started on. Go back to FridgeFit where you typed your email and enter the 6-digit code from the same email instead."));
  }
  try {
    const user = await exchangeCode({ code: params.get("code"), verifier: pkce.verifier });
    startSession(req, res, user);
    writeLog({ type: "auth", event: "signed_in", provider: user.provider });
    redirect(res, "/");
  } catch (error) {
    sendHtml(res, 400, signInPage("Not signed in", explainAuthError(error)));
  }
}

async function signOut(req, res) {
  addCookie(req, res, SESSION_COOKIE, "", 0);
  addCookie(req, res, GMAIL_COOKIE, "", 0);   // on a shared device, signing out also forgets Gmail
  addCookie(req, res, OUTLOOK_COOKIE, "", 0);
  sendJson(res, 200, { ok: true });
}

// Dev-only: sign in as any email without a real email, for automated tests. Never on Vercel.
async function devLogin(req, res) {
  if (!devLoginAllowed()) return sendJson(res, 404, { error: "Not found" });
  const email = String(new URL(req.url, "http://localhost").searchParams.get("email") || "tester@fridgefit.local").toLowerCase();
  let id = localUserId(email);
  if (supabaseConfigured()) id = await devFindOrCreateUser(email);
  startSession(req, res, { id, email });
  redirect(res, "/");
}

/* "Try the demo": a new, empty account for each visitor, no email or password. Capped per day
   (demoDailyLimit in config.json, default 30) so the link can't run up the AI bill. */
async function demoLogin(req, res) {
  if (LOCAL_MODE) { startSession(req, res, LOCAL_USER); return sendJson(res, 200, { ok: true }); }
  if (!requireAccounts(res)) return;
  try {
    const base = process.env.SUPABASE_URL.replace(/\/+$/, "") + "/auth/v1/admin/users";
    const key = (process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY).trim();
    const headers = { apikey: key, ...(key.startsWith("eyJ") ? { Authorization: `Bearer ${key}` } : {}), "Content-Type": "application/json" };
    const today = new Date().toISOString().slice(0, 10);
    const list = await (await fetch(`${base}?per_page=1000`, { headers })).json();
    const madeToday = (list.users || []).filter((u) => String(u.email || "").endsWith("@" + DEMO_DOMAIN) && String(u.created_at || "").startsWith(today)).length;
    if (madeToday >= (Number(readConfig().demoDailyLimit) || 30)) {
      return sendJson(res, 429, { error: "The demo is busy today. Please sign in with Google or your email instead." });
    }
    const email = `demo-${crypto.randomBytes(5).toString("hex")}@${DEMO_DOMAIN}`;
    const created = await fetch(base, { method: "POST", headers, body: JSON.stringify({ email, email_confirm: true }) });
    if (!created.ok) throw new Error(`Supabase said ${created.status}`);
    startSession(req, res, { id: (await created.json()).id, email });
    writeLog({ type: "auth", event: "signed_in", provider: "demo" });
    sendJson(res, 200, { ok: true });
  } catch (error) {
    writeLog({ type: "auth_error", step: "demo", error: error.message });
    sendJson(res, 500, { error: "Couldn't start the demo. Please try again, or sign in." });
  }
}

async function devFindOrCreateUser(email) {
  const base = process.env.SUPABASE_URL.replace(/\/+$/, "") + "/auth/v1/admin/users";
  const key = (process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY).trim();
  const headers = { apikey: key, ...(key.startsWith("eyJ") ? { Authorization: `Bearer ${key}` } : {}), "Content-Type": "application/json" };
  const created = await fetch(base, { method: "POST", headers, body: JSON.stringify({ email, email_confirm: true }) });
  if (created.ok) return (await created.json()).id;
  const list = await (await fetch(`${base}?per_page=1000`, { headers })).json();
  const hit = (list.users || []).find((u) => (u.email || "").toLowerCase() === email);
  if (!hit) throw new Error(`Couldn't create or find the dev user ${email}.`);
  return hit.id;
}

/* ------------------------------ account data ------------------------------ */

// Returns the signed-in person, or sends 401/503 and returns null
function requireUser(req, res) {
  if (!store) { sendJson(res, 503, { error: "Accounts aren't set up on this server yet." }); return null; }
  const user = currentUser(req);
  if (!user) { sendJson(res, 401, { error: "Please sign in.", signIn: true }); return null; }
  return user;
}

async function withUser(req, res, fn) {
  const user = requireUser(req, res);
  if (!user) return;
  try {
    sendJson(res, 200, await fn(user, req.method === "GET" || req.method === "DELETE" ? {} : await readBody(req)));
  } catch (error) {
    writeLog({ type: "data_error", path: req.url, error: error.message });
    sendJson(res, error.status || 500, { error: error.status ? error.message : "Couldn't save that. Check your connection and try again." });
  }
}

async function deleteAccount(req, res) {
  const user = requireUser(req, res);
  if (!user) return;
  const token = readToken(req);
  if (token?.refresh_token || token?.access_token) {
    await fetch(`https://oauth2.googleapis.com/revoke?token=${encodeURIComponent(token.refresh_token || token.access_token)}`, { method: "POST" }).catch(() => {});
  }
  await deleteUserData(store, user);
  if (supabaseConfigured() && !user.local) await deleteAuthUser({ userId: user.id });
  addCookie(req, res, SESSION_COOKIE, "", 0);
  addCookie(req, res, GMAIL_COOKIE, "", 0);
  addCookie(req, res, OUTLOOK_COOKIE, "", 0);
  writeLog({ type: "auth", event: "account_deleted" });
  sendJson(res, 200, { ok: true });
}

/* ------------------------------ AI gate ------------------------------ */

// Every AI step goes through here: real AI on, signed in, and under today's limit.
// Returns true when it already sent the response (blocked).
async function blockedFromAI(req, res) {
  const s = status(req);
  if (s.mode !== "real") { sendJson(res, 409, { error: `Real AI is off: ${s.reason}` }); return true; }
  const user = requireUser(req, res);
  if (!user) return true;
  const usage = await chargeAI(store, user, dailyLimit(user));
  if (!usage.allowed) {
    writeLog({ type: "ai_limit", limit: usage.limit });
    sendJson(res, 429, { error: `You've used today's ${usage.limit} AI requests. They reset at midnight UTC.`, limitReached: true, limit: usage.limit });
    return true;
  }
  return false;
}

/* ------------------------------ routes ------------------------------ */

export async function handler(req, res) {
  try {
    const { pathname } = new URL(req.url, "http://localhost");
    const route = `${req.method} ${pathname}`;
    if (route === "GET /api/status") return sendJson(res, 200, status(req));

    // Sign-in (Google sign-in is /auth/signin/google; /auth/google is the separate Gmail connection)
    if (route === "GET /auth/signin/google") return startProviderSignIn(req, res, "google");
    if (route === "GET /auth/signin/microsoft") return startProviderSignIn(req, res, "azure");
    if (route === "POST /auth/email") return await startEmailSignIn(req, res);
    if (route === "POST /auth/email/verify") return await verifyEmailSignIn(req, res);
    if (route === "GET /auth/callback") return await finishSignIn(req, res);
    if (route === "POST /auth/logout") return await signOut(req, res);
    if (route === "GET /auth/dev-login") return await devLogin(req, res);
    if (route === "POST /auth/demo") return await demoLogin(req, res);

    // The person's saved data
    if (route === "GET /api/me") {
      const q = new URL(req.url, "http://localhost").searchParams;
      return await withUser(req, res, async (user) => ({
        ...(await loadMe(store, user, { limit: dailyLimit(user) })),
        history: await history(store, user, { today: q.get("today"), tzOffset: q.get("tz"), catalog: await loadCatalog().catch(() => []) }),
      }));
    }
    if (route === "PUT /api/profile") return await withUser(req, res, (user, body) => saveProfile(store, user, body));
    if (route === "PUT /api/inventory") return await withUser(req, res, (user, body) => syncInventory(store, user, body));
    if (route === "PUT /api/marks") return await withUser(req, res, (user, body) => { statsCache.at = 0; return syncMarks(store, user, body); });
    if (route === "PUT /api/shopping") return await withUser(req, res, (user, body) => saveShopping(store, user, body));
    if (route === "POST /api/meals") return await withUser(req, res, (user, body) => addMeal(store, user, body));
    if (req.method === "PATCH" && pathname.startsWith("/api/meals/")) {
      const mealId = decodeURIComponent(pathname.slice("/api/meals/".length));
      return await withUser(req, res, (user, body) => { statsCache.at = 0; tasteCache.at = 0; return updateMeal(store, user, mealId, body); });
    }
    if (route === "GET /api/history") {
      const q = new URL(req.url, "http://localhost").searchParams;
      return await withUser(req, res, async (user) => history(store, user, { today: q.get("today"), tzOffset: q.get("tz"), catalog: await loadCatalog().catch(() => []) }));
    }
    if (route === "DELETE /api/account") return await deleteAccount(req, res);

    // Recipes from the catalog, ranked for this person (no AI, no daily limit)
    if (route === "POST /api/recipes/shortlist") return await recipeRoute(req, res, (c, ctx) => rank.tonightFallback(c, ctx));
    if (route === "POST /api/recipes/search") return await recipeRoute(req, res, (c, ctx, b) => rank.search(c, ctx, String(b.query || "").slice(0, 200), b.chip || null), { community: true });
    if (route === "POST /api/recipes/similar") return await recipeRoute(req, res, (c, ctx, b) => rank.similar(c, ctx, String(b.recipeId || "")), { community: true });
    if (route === "POST /api/recipes/replacement") return await recipeRoute(req, res, (c, ctx, b) => rank.replacement(c, ctx, String(b.recipeId || ""), String(b.prompt || ""), b.ingKey ? String(b.ingKey) : null));
    if (route === "POST /api/recipes/next") return await recipeRoute(req, res, (c, ctx) => rank.next(c, ctx));
    if (route === "POST /api/recipes/taste") return await recipeRoute(req, res, (c, ctx) => rank.tasteExamples(c, ctx), { community: false });
    if (route === "POST /api/recipes/get") return await recipeRoute(req, res, (c, ctx, b) => rank.byIds(c, ctx, (Array.isArray(b.ids) ? b.ids : []).slice(0, 100).map(String)), { community: true });
    // Recipes people add themselves
    if (route === "POST /api/recipes/mine") return await recipeRoute(req, res, (c, ctx) => ({ ...rank.byIds(c, ctx, c.filter((r) => r.community && r.community.mine).map((r) => r.id)), setUp: !communityCache.error }), { community: true });
    if (route === "POST /api/my-recipes") return await saveUserRecipe(req, res);
    if (route === "DELETE /api/my-recipes") return await deleteUserRecipe(req, res);
    if (route === "POST /api/recipe-report") return await reportRecipe(req, res);
    if (route === "GET /api/admin/community" || route === "POST /api/admin/community") {
      if (!isAdmin(currentUser(req))) return sendJson(res, 404, { error: "Not found" });
      return await adminCommunity(req, res);
    }
    if (route === "POST /api/recipe-import") return (await blockedFromAI(req, res)) || (await handleRecipeImport(req, res));
    if (route === "POST /api/recipe-photo") return await handleRecipePhoto(req, res);

    // AI steps
    if (route === "POST /api/tonight") return (await blockedFromAI(req, res)) || (await handleTonight(req, res));
    if (route === "POST /api/swaps") return (await blockedFromAI(req, res)) || (await handleSwaps(req, res));
    if (route === "POST /api/recalibrate") return (await blockedFromAI(req, res)) || (await handleRecalibrate(req, res));
    if (route === "POST /api/receipt-text") return (await blockedFromAI(req, res)) || (await handleReceiptText(req, res));
    if (route === "POST /api/photo") return (await blockedFromAI(req, res)) || (await handleImageStep(req, res, photoStep));
    if (route === "POST /api/receipt") return (await blockedFromAI(req, res)) || (await handleImageStep(req, res, receiptStep));

    // Gmail (invite-only beta)
    if (route === "GET /api/gmail/status") return sendJson(res, 200, await gmailStatus(req));
    if (route === "POST /api/gmail/request") return await withUser(req, res, (user, body) => requestGmail(store, user, body));
    if (route === "POST /api/gmail/scan") {
      if (!(await gmailAllowed(req))) return sendJson(res, 403, { error: "Gmail is in an invite-only beta for now." });
      return (await blockedFromAI(req, res)) || (await handleGmailScan(req, res));
    }
    if (route === "POST /api/gmail/disconnect") return await disconnectGmail(req, res);
    if (route === "GET /auth/google") return await startGmailAuth(req, res);

    // Forwarding inbox (everyone), and the admin connecting it
    if (route === "GET /api/forward/status") return await forwardStatus(req, res);
    if (route === "POST /api/forward/senders") return await withUser(req, res, (user, body) => addSender(store, user, body, newSenderCode));
    if (route === "DELETE /api/forward/senders") return await withUser(req, res, async (user) => removeSender(store, user, { email: new URL(req.url, "http://localhost").searchParams.get("email") }));
    if (route === "POST /api/forward/scan") return (await blockedFromAI(req, res)) || (await handleForwardScan(req, res));
    if (route === "GET /api/forward/gmail-code") return await forwardGmailCode(req, res);
    if (route === "GET /auth/inbox") return await startInboxAuth(req, res);

    // Outlook connect (everyone, read-only)
    if (route === "GET /api/outlook/status") return sendJson(res, 200, outlookStatus(req));
    if (route === "POST /api/outlook/scan") return (await blockedFromAI(req, res)) || (await handleOutlookScan(req, res));
    if (route === "POST /api/outlook/disconnect") return disconnectOutlook(req, res);
    if (route === "GET /auth/outlook") return startOutlookAuth(req, res);
    if (route === "GET /auth/outlook/callback") return await finishOutlookAuth(req, res);

    // Admin: Gmail beta requests (only for ADMIN_EMAILS)
    if (route === "GET /api/admin/metrics") {
      if (!isAdmin(currentUser(req))) return sendJson(res, 404, { error: "Not found" });
      return await withUser(req, res, () => learningMetrics(store));
    }
    if (route === "GET /api/admin/gmail" || route === "POST /api/admin/gmail") {
      const user = currentUser(req);
      if (!isAdmin(user)) return sendJson(res, 404, { error: "Not found" });
      return await withUser(req, res, (u, body) => (req.method === "GET" ? listGmailRequests(store) : decideGmail(store, body)));
    }
    if (route === "GET /auth/google/callback") return await finishGmailAuth(req, res);

    // The data loop: every tap and piece of feedback
    if (route === "POST /api/log") {
      const body = await readBody(req);
      const type = String(body.type || "event").slice(0, 40);
      const message = String(body.message || "").slice(0, 4000);
      writeLog({ type: "ui_event", event: type, message: ON_VERCEL ? undefined : message });
      const user = currentUser(req);
      const data = body.data && typeof body.data === "object" && JSON.stringify(body.data).length <= 8000 ? body.data : null;
      if (store && user) await logEvent(store, user, { type, message, data }).catch((e) => writeLog({ type: "data_error", error: e.message }));
      return sendJson(res, 200, { ok: true });
    }
    if (route === "GET /log") return serveLogPage(res);
    if (req.method === "GET" && pathname.startsWith("/log-images/") && !ON_VERCEL) return serveLogImage(req, res);
    if (req.method === "GET") return serveStatic(req, res);
    sendJson(res, 405, { error: "Method not allowed" });
  } catch (error) {
    sendJson(res, 500, { error: error.message });
  }
}

// Start a local server only when this file is run directly (npm start), not when Vercel imports it
const runDirectly = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (runDirectly) {
  http.createServer(handler).listen(PORT, "127.0.0.1", () => {
    const s = status({ headers: {} });
    console.log(`FridgeFit is running at http://localhost:${PORT}`);
    console.log(s.mode === "real" ? `AI: real (${s.model})` : `AI: simulated (${s.reason})`);
    console.log(LOCAL_MODE
      ? "Accounts: laptop mode (one person, saved to data/local-db.json)"
      : `Accounts: Supabase${supabaseConfigured() ? "" : " auth only, database keys missing"}${devLoginAllowed() ? " · dev login on at /auth/dev-login" : ""}`);
    console.log(`Gmail: ${gmailConfigured() ? "ready to connect" : "not set up (see README)"}`);
    console.log(`Log: http://localhost:${PORT}/log   (file: logs/ai-log.jsonl)`);
    console.log("Press Ctrl+C to stop.");
  });
}
