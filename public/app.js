/*
 * FridgeFit prototype: app logic
 * --------------------------------
 * Sections:
 *   1. State: everything the prototype remembers while it is open
 *   2. On-screen log: records every action and piece of feedback
 *   3. AI: the ONLY code that reads simulated_responses.js
 *   4. Helpers: small shared functions
 *   5. Screens: one function per screen, each returns HTML
 *   6. Actions: what happens when buttons are tapped
 *   7. Render: draws the current screen
 *
 * Nothing is saved: refreshing the page starts over.
 */

/* =========================== 1. STATE =========================== */
const state = {
  screen: "loading",         // account.js moves on once it knows who is signed in
  shopping: [],              // the shopping list (shopping.js), saved with the account
  setupDone: false,          // saved with the profile; true once the first grocery list is confirmed
  prefs: { cuisines: [], dislikes: [], allergies: [], diets: [], skill: null, time: null, budget: null, custom: { cuisines: [], allergies: [] } },
  tasteAnswers: {},          // example recipe id -> "yes" | "no"
  quizError: false,
  receiptStage: "preview",   // preview → scanning → scanned
  unclearAnswer: null,       // null | "yes" | "no" | chosen alternative
  inventory: [],             // perishables (produce, meat, dairy) only
  editingItem: null,         // id of the perishable being corrected
  scan: null,                // a receipt, photo or email scan in progress (see scan.js)
  scanSummary: null,         // what the last scan added, shown on the groceries hub
  sourcesDone: {},           // receipt / photo / email -> { items, note } once that source has been used
  adding: null,              // the "Add an item" form on the perishables screen: { when, name, qty }

  // Step 2-4: home screen
  home: {
    list: [],                // [{ recipeId, reason }]: the cards currently shown
    mode: "tonight",         // "tonight" | "search" | "similar"
    title: "Suggested recipes",
    subtitle: "",
    query: "",
    chip: null,
    highlight: null,         // recipe id to mark "Updated for you" after feedback / save
  },
  tonight: null,             // tonight's suggestions; kept so feedback changes stick
  saved: [],                 // recipe ids saved for later
  rejected: [],              // recipe ids the user gave feedback on (not shown again)
  recipeMods: {},            // recipeId -> { ingredientKey: { status: "missing" | "swapped", sub } }
  currentRecipe: null,       // recipe id open on the review screen
  freshnessAnswers: {},      // inventory id -> "yes" | "no" (freshness check before cooking)
  review: { swapFor: null, swapTitle: "", pickDislike: false, notice: "" },

  // Step 5-6: cooking and wrap-up
  cook: null,                // { recipeId, step, issueOpen, issueKey, notice, wentBad: [], usedBeforeBad: [], photo, saved, process: [], comment }
  cookbook: [],              // meals saved: { recipeId, name, swaps, photo }

  // Step 7-8: next-day follow-up and progress
  follow: null,              // { taste, recipe: [], ingredients: {id: answer}, still: {id: answer}, comment }
  progress: null,            // numbers shown on the progress screen
  stats: null,               // running totals: starts from the simulated past week, grows with every meal
};

/* The backend (server.js): real AI, accounts and saved data. Opened as a plain file, everything stays
   simulated and nothing is saved. account.js loads the person's data and decides the first screen. */
const BACKEND = { available: false, mode: "simulated", model: null, reason: "", signedIn: false, user: null, accounts: null, devLogin: false, providers: [] };

/* Recipes from the server's catalog, by id. Every recipe request adds to it, with `invId` already set for
   this person's groceries. The 19 built-in recipes in simulated_responses.js are only used when the app
   is opened as a plain file, without the server. */
const RECIPES = {};
function recipeById(id) {
  return RECIPES[id] || SIM.recipes[id];
}
function rememberRecipes(map) {
  Object.assign(RECIPES, map || {});
}

/* Every call to the backend goes through here. The session is an HTTP-only cookie, so there's
   nothing to attach. A 401 means the session ended, so account.js sends the person to sign in. */
function apiFetch(url, options = {}) {
  return fetch(url, { credentials: "same-origin", ...options }).then((res) => {
    if (res.status === 401 && typeof onSignedOut === "function") onSignedOut();
    return res;
  });
}

/* Is the AI on, and who is signed in? */
function loadBackendStatus() {
  if (!location.protocol.startsWith("http")) return Promise.resolve(null);
  return fetch("/api/status", { credentials: "same-origin" })
    .then((r) => r.json())
    .then((s) => {
      Object.assign(BACKEND, {
        available: true, mode: s.mode, model: s.model, reason: s.reason || "",
        signedIn: !!s.signedIn, user: s.user, accounts: s.accounts, devLogin: !!s.devLogin, providers: s.providers || [],
      });
      return s;
    })
    .catch(() => null);
}

/* ======================== 2. ON-SCREEN LOG ======================== */
const logEntries = [];

/* type: Setup, Inventory, AI, Recipe, Feedback, Cooking, Follow-up, Progress */
function log(type, message) {
  const time = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
  logEntries.push({ type, message, time });
  renderLog();
  if (BACKEND.available) {
    apiFetch("/api/log", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ type, message }) }).catch(() => {});
  }
}

function renderLog() {
  document.getElementById("logCount").textContent = logEntries.length;
  const list = document.getElementById("logList");
  if (!logEntries.length) {
    list.innerHTML = `<li class="log-empty">Nothing yet. Tap through the app and each action shows up here.</li>`;
    return;
  }
  list.innerHTML = logEntries
    .map((e, i) => `
      <li class="log-item">
        <div class="log-meta"><span class="log-num">#${i + 1}</span>
          <span class="log-type type-${e.type.toLowerCase().replace(/[^a-z]/g, "")}">${e.type}</span>
          <span class="log-time">${e.time}</span></div>
        <div class="log-msg">${escapeHtml(e.message)}</div>
      </li>`)
    .reverse()   // newest on top
    .join("");
}

function toggleLog() {
  document.body.classList.toggle("log-hidden");
}

/* ============================= 3. AI ============================= */
/* Simulated AI. Each function returns predefined data from SIM.
   To connect a real model, change the body of one function here. */
const AI = {
  readReceipt() {
    return SIM.receipt;
  },
  unclearLineQuestion() {
    return SIM.unclearQuestion;
  },
  findPerishables() {
    // Copy so edits in the app don't change the original data
    return SIM.perishables.map((p) => ({ ...p, status: "detected" }));
  },

  recipe(id) {
    return recipeById(id);
  },

  /* Recipes never include the user's allergens (or disliked ingredients) */
  isAllowed(recipe) {
    if (state.prefs.allergies.some((a) => allergyHits(a, recipe.ingredients))) return false;
    if ((recipe.dislikeTags || []).some((d) => state.prefs.dislikes.includes(d))) return false;
    if (state.prefs.dislikes.some((d) => FFFood.dislikeHits(d, [...recipe.ingredients, { name: recipe.name }]))) return false;
    if ((state.prefs.diets || []).some((d) => FFFood.dietBlocks(d, recipe))) return false;
    return true;
  },

  /* Simple ranking rule: favor recipes that use items expiring soonest, then predicted rating */
  rank(ids) {
    const urgencyScore = { urgent: 3, soon: 2, week: 1, long: 0 };
    const p = state.prefs;
    const score = (id) => {
      const r = recipeById(id);
      const uses = r.ingredients.map((i) => inventoryItem(i.invId)).filter(Boolean);
      let s = uses.reduce((sum, item) => sum + urgencyScore[item.urgency], 0) + r.predictedRating;
      if (likesCuisine(r.cuisine)) s += 1.5;                              // cuisines they like
      tasteDishes().filter((e) => e.cuisine === r.cuisine).forEach((e) => {
        if (state.tasteAnswers[e.id] === "yes") s += 0.5;                 // Yes / No on example recipes
        if (state.tasteAnswers[e.id] === "no") s -= 0.5;
      });
      if (r.minutes > minutesTonight()) s -= 3;                           // time available
      if (p.skill === "Beginner") s += { Easy: 0.5, Medium: 0, Hard: -1 }[r.difficulty] || 0;
      s -= 2 * unavailableCount(id);                                      // needs things they don't have
      return s;
    };
    return [...ids].sort((a, b) => score(b) - score(a));
  },

  /* Tonight's 3 suggestions: the predefined picks, topped up from the ranked pool if any are filtered out */
  tonight() {
    const usable = (id) => AI.isAllowed(recipeById(id)) && !state.saved.includes(id) &&
      !state.rejected.includes(id) && !usesUnavailable(id);
    const p = state.prefs;
    // The spec's example profile (likes Mediterranean or no cuisine picked, 30+ min) gets the spec's 3 picks.
    const exampleProfile = (!p.cuisines.length || p.cuisines.includes("Mediterranean")) && minutesTonight() >= 25;
    let ids = exampleProfile ? SIM.homeDefault.filter(usable) : [];
    const extra = AI.rank(Object.keys(SIM.recipes).filter((id) => usable(id) && !ids.includes(id)));
    ids = ids.concat(extra).slice(0, 3);
    if (ids.length < 3) {   // not enough recipes you fully have: fill with the closest matches
      const closest = AI.rank(Object.keys(SIM.recipes).filter((id) => AI.isAllowed(recipeById(id)) &&
        !state.saved.includes(id) && !state.rejected.includes(id) && !ids.includes(id)));
      ids = ids.concat(closest).slice(0, 3);
    }
    return ids.map((id) => {
      const r = recipeById(id);
      const liked = !exampleProfile && likesCuisine(r.cuisine);
      return { recipeId: id, reason: liked ? `Because you liked ${r.cuisine} dishes. ${r.reason}` : r.reason };
    });
  },

  /* Search text and/or a filter chip → 3-5 matches, still ranked by what's expiring */
  search(query, chip) {
    const q = query.trim().toLowerCase();
    const matches = Object.keys(SIM.recipes).filter((id) => {
      const r = recipeById(id);
      if (!AI.isAllowed(r) || state.rejected.includes(id)) return false;
      if (chip && !r.tags.includes(chip)) return false;
      if (q) {
        const text = [r.name, r.cuisine, ...r.tags, ...r.ingredients.map((i) => i.name)].join(" ").toLowerCase();
        if (!q.split(/\s+/).every((word) => text.includes(word))) return false;
      }
      return true;
    });
    return AI.rank(matches).slice(0, 5).map((id) => ({ recipeId: id, reason: recipeById(id).reason }));
  },

  /* Substitutes for an ingredient. Options with the user's allergens are never offered. */
  /* Substitutes for an ingredient. Built-in recipes (plain-file demo) use the written list; catalog
     recipes ask the server, which asks the AI and removes anything hitting an allergy or dislike.
     Returns { allowed, hidden, loading, error }. */
  swapOptions(ingKey) {
    const recipeId = state.currentRecipe;
    if (!RECIPES[recipeId]) {
      const all = SIM.swaps[ingKey] || [{ name: "Leave it out", invId: null, allergens: [], note: "Skip it" }];
      const blocked = (o) => state.prefs.allergies.some((a) => allergyHits(a, [o])) ||
        state.prefs.dislikes.some((d) => FFFood.dislikeHits(d, [o])) || (state.prefs.diets || []).some((d) => FFFood.dietBlocksFood(d, o.name));
      return { allowed: all.filter((o) => !blocked(o)), hidden: all.filter(blocked) };
    }
    const cached = (state.swapCache || {})[`${recipeId}|${ingKey}`];
    if (!cached) { loadSwaps(recipeId, ingKey); return { allowed: [], hidden: [], loading: true }; }
    return cached;
  },

  /* Higher-risk item (meat, fish, dairy, eggs, leftovers) near the end of its estimate → ask a freshness check */
  freshnessCheckFor(recipeId) {
    const ing = currentIngredients(recipeId).find((i) => {
      const item = inventoryItem(i.invId);
      return item && item.highRisk && ["urgent", "soon"].includes(item.urgency);
    });
    if (!ing) return null;
    return { invId: ing.invId, ...freshnessWording(ing.invId) };
  },

  /* Feedback → a replacement recipe that addresses the reason.
     Uses the predefined answer when there is one, otherwise a simple rule. */
  replacementFor(prompt, recipeId, ingKey) {
    const r = recipeById(recipeId);
    const onScreen = state.home.list.concat(state.tonight || []).map((e) => e.recipeId);
    const ok = (id) => id !== recipeId && recipeById(id) && AI.isAllowed(recipeById(id)) &&
      !onScreen.includes(id) && !state.saved.includes(id) && !state.rejected.includes(id) &&
      !usesUnavailable(id);                                   // never suggest spoiled / missing food
    const disliked = recipeById(recipeId).ingredients.find((i) => i.key === ingKey);
    const level = { Easy: 0, Medium: 1, Hard: 2 };
    // What "addresses the reason" means for each prompt
    const fixes = {
      "Too hard": (x) => x.stepCount < r.stepCount || level[x.difficulty] < level[r.difficulty],
      "Too long": (x) => x.minutes < r.minutes,
      "Not in the mood": (x) => x.cuisine !== r.cuisine,
      "Don't like an ingredient": (x) => !x.ingredients.some((i) => i.key === ingKey || (disliked && disliked.invId && i.invId === disliked.invId)),
    }[prompt];

    const table = SIM.feedbackReplacements[prompt] || {};
    const preset = table[prompt === "Don't like an ingredient" ? ingKey : recipeId];
    if (preset && ok(preset.recipeId) && fixes(recipeById(preset.recipeId))) return preset;

    const pool = AI.rank(Object.keys(SIM.recipes).filter(ok));
    let id = pool.find((x) => fixes(recipeById(x)));
    const x = id && recipeById(id);
    if (id) {
      const reason = {
        "Too hard": `Easier: ${x.stepCount} steps, ${x.minutes} minutes`,
        "Too long": `Quicker: ${x.minutes} minutes`,
        "Not in the mood": `Something different: ${x.cuisine}. ${x.reason}`,
        "Don't like an ingredient": `No ${disliked ? disliked.name.toLowerCase() : ingKey}: ${lowerFirst(x.reason)}`,
      }[prompt];
      return { recipeId: id, reason };
    }
    // Nothing truly addresses it: say so honestly instead of pretending
    if (prompt === "Too hard" || prompt === "Too long") {
      const by = prompt === "Too hard" ? "stepCount" : "minutes";
      id = [...pool].sort((a, b) => recipeById(a)[by] - recipeById(b)[by])[0];
      if (id) return { recipeId: id, reason: prompt === "Too hard"
        ? `Simplest option left: ${recipeById(id).stepCount} steps` : `Quickest option left: ${recipeById(id).minutes} minutes` };
    }
    return pool[0] ? { recipeId: pool[0], reason: recipeById(pool[0]).reason } : null;
  },

  /* "Show similar" → 3-5 similar recipes */
  similarTo(recipeId) {
    const r = recipeById(recipeId);
    const allowed = (id) => id !== recipeId && recipeById(id) && AI.isAllowed(recipeById(id)) &&
      !state.rejected.includes(id) && !state.saved.includes(id);
    // Prefer recipes that don't need spoiled / missing food; fall back only if too few
    const fresh = Object.keys(SIM.recipes).filter((id) => allowed(id) && !usesUnavailable(id));
    const ok = fresh.length >= 3 ? (id) => fresh.includes(id) : allowed;
    let ids = (SIM.similarRecipes[recipeId] || []).filter(ok);
    if (ids.length < 3) {   // top up with the same cuisine, then anything ranked
      const ranked = AI.rank(Object.keys(SIM.recipes).filter((id) => ok(id) && !ids.includes(id)));
      ids = ids.concat(ranked.filter((id) => recipeById(id).cuisine === r.cuisine), ranked.filter((id) => recipeById(id).cuisine !== r.cuisine));
    }
    const prefix = SIM.similarReason[recipeId] || `Similar to ${r.name}`;
    return ids.slice(0, 5).map((id) => ({ recipeId: id, reason: `${prefix}. ${recipeById(id).reason}` }));
  },

  /* Next recipe to fill an empty spot (used after "Save for later") */
  nextRecipe() {
    const onScreen = state.home.list.concat(state.tonight || []).map((e) => e.recipeId);
    const pool = Object.keys(SIM.recipes).filter((id) =>
      AI.isAllowed(recipeById(id)) && !onScreen.includes(id) && !state.saved.includes(id) &&
      !state.rejected.includes(id) && !usesUnavailable(id));
    const id = AI.rank(pool)[0];
    return id ? { recipeId: id, reason: "New pick: " + lowerFirst(recipeById(id).reason) } : null;
  },
};

/* =========================== 4. HELPERS =========================== */
function escapeHtml(text) {
  return String(text).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

/* Line icons (Lucide-style, 24×24, stroked). icon("clock") or icon("clock", "sm"). Used instead of emoji. */
const ICONS = {
  search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  gauge: '<path d="M4 18a8 8 0 1 1 16 0"/><path d="m12 18 4-6"/>',
  check: '<path d="m5 12 5 5 9-10"/>',
  back: '<path d="m15 18-6-6 6-6"/>',
  chev: '<path d="m9 18 6-6-6-6"/>',
  bookmark: '<path d="M6 4h12v17l-6-4-6 4z"/>',
  home: '<path d="M4 11 12 4l8 7v9h-5v-6H9v6H4z"/>',
  fridge: '<rect x="6" y="3" width="12" height="18" rx="2"/><path d="M6 10h12M9 6v2M9 13v3"/>',
  user: '<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/>',
  swap: '<path d="M7 4 3 8l4 4M3 8h14M17 20l4-4-4-4M21 16H7"/>',
  receipt: '<path d="M6 3h12v18l-3-2-3 2-3-2-3 2z"/><path d="M9 8h6M9 12h6"/>',
  camera: '<path d="M4 8h3l2-3h6l2 3h3v11H4z"/><circle cx="12" cy="13" r="3.5"/>',
  image: '<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="9" cy="10" r="2"/><path d="m21 16-5-5-9 9"/>',
  mail: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="m3 7 9 6 9-6"/>',
  inbox: '<path d="M3 13h5l1 3h6l1-3h5"/><path d="M5 5h14l2 8v6H3v-6z"/>',
  forward: '<path d="m15 10 5 5-5 5"/><path d="M4 4v7a4 4 0 0 0 4 4h12"/>',
  clipboard: '<rect x="6" y="4" width="12" height="17" rx="2"/><path d="M9 4V3h6v1M9 10h6M9 14h4"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  alert: '<path d="M12 3 2 20h20z"/><path d="M12 10v4M12 17h.01"/>',
  leaf: '<path d="M5 19C5 10 10 5 19 5c0 9-5 14-14 14z"/><path d="M5 19 13 11"/>',
  x: '<path d="M6 6l12 12M18 6 6 18"/>',
  pencil: '<path d="M4 20h4L19 9l-4-4L4 16z"/><path d="m13 7 4 4"/>',
  lock: '<rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/>',
  sparkle: '<path d="M12 3v4M12 17v4M3 12h4M17 12h4M6 6l2.5 2.5M15.5 15.5 18 18M6 18l2.5-2.5M15.5 8.5 18 6"/>',
  trend: '<path d="m3 17 6-6 4 4 8-8"/><path d="M15 7h6v6"/>',
  hourglass: '<path d="M6 3h12M6 21h12M7 3c0 5 10 5 10 9s-10 4-10 9M17 3c0 5-10 5-10 9"/>',
  jar: '<path d="M8 3h8v3H8z"/><path d="M7 6h10a1 1 0 0 1 1 1v12a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2V7a1 1 0 0 1 1-1z"/>',
  mic: '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/>',
  moon: '<path d="M20 14A8 8 0 1 1 10 4a6 6 0 0 0 10 10z"/>',
  bell: '<path d="M6 16V11a6 6 0 0 1 12 0v5l2 2H4z"/><path d="M10 21h4"/>',
  book: '<path d="M4 5a2 2 0 0 1 2-2h13v16H6a2 2 0 0 0-2 2z"/><path d="M4 19V5"/>',
  utensils: '<path d="M7 3v8M5 3v5a2 2 0 0 0 4 0V3M7 11v10M17 3c-2 0-3 2-3 5v5h3v8"/>',
  trash: '<path d="M4 7h16M9 7V4h6v3M6 7l1 14h10l1-14"/>',
  wifiOff: '<path d="M3 3l18 18M8.5 16.5a5 5 0 0 1 7 0M5 13a10 10 0 0 1 5-2.7M19 13a10 10 0 0 0-2.3-1.6M12 20h.01"/>',
  tools: '<path d="M14 7a4 4 0 0 1 5 5l-9 9-4-4 9-9z"/><path d="M5 5l4 4"/>',
  copy: '<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V5a1 1 0 0 0-1-1H5a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h3"/>',
  signOut: '<path d="M15 4h4v16h-4M10 8l-4 4 4 4M6 12h10"/>',
  next: '<path d="M5 12h14M13 6l6 6-6 6"/>',
  prev: '<path d="M19 12H5M11 6l-6 6 6 6"/>',
};
function icon(name, size = "") {
  return `<svg class="ic ${size}" viewBox="0 0 24 24" aria-hidden="true">${ICONS[name] || ""}</svg>`;
}
const BRAND = `<span class="brand-mark">${icon("leaf")}</span>FridgeFit`;

/* A neutral tile with the cuisine name, for recipes without a photo (the built-in demo recipes) */
function cuisineLabel(r) {
  return `<span class="cuisine-label">${escapeHtml(r.cuisine || (r.tags || [])[0] || "")}</span>`;
}

function go(screen) {
  if (screen === "home" && state.home.stale) {          // just cooked: fresh picks without that dish
    state.home.stale = false;
    Object.assign(state.home, { query: "", chip: null });
    state.screen = screen;
    showTonight("Back to tonight (after cooking)");
  }
  state.screen = screen;
  document.getElementById("toast").classList.remove("show");
  render({ scrollTop: true });
}

let toastTimer;
function toast(message) {
  const el = document.getElementById("toast");
  el.textContent = message;
  el.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove("show"), 3200);
}

function chip(label, selected, onclick, extraClass = "") {
  const check = selected && !extraClass.includes("no-check") ? icon("check") : "";
  return `<button class="chip ${selected ? "selected" : ""} ${extraClass}" onclick="${onclick}">${check}${escapeHtml(label)}</button>`;
}

function expectationCard(which) {
  const rows = {
    learn: `<div class="expect-row"><span class="expect-icon">${icon("trend")}</span><div><b>Suggestions get better the more you cook.</b><span>Day one is a starting point. FridgeFit learns from what you cook, skip, and enjoy.</span></div></div>`,
    estimate: `<div class="expect-row"><span class="expect-icon">${icon("receipt")}</span><div><b>Your inventory is our best estimate. You'll confirm ingredients before cooking.</b><span>Freshness is always an estimated range, never an exact date.</span></div></div>`,
  };
  const list = which === "both" ? ["learn", "estimate"] : [which];
  return `<div class="expect-card">${list.map((k) => rows[k]).join("")}</div>`;
}

function lowerFirst(text) {
  return text.charAt(0).toLowerCase() + text.slice(1);
}

/* Ratings on a recipe (lib/taste.js on the server):
     Community  "★ 4.4 · 18 ratings": everyone's latest rating, averaged
     For you    "For you ★ 4.7": from cooks with your taste and how you rate the cuisine, only when
                there's something real behind it. The recipe page also says why.
   The plain-file demo has neither, so it keeps its pretend prediction. */
function ratingLine(r, { long = false } = {}) {
  if (!r.ratings && !r.forYou) {
    return r.predictedRating == null ? "" : `Predicted for you <b>${r.predictedRating.toFixed(1)} / 5</b>`;
  }
  const parts = [];
  const c = r.ratings || { count: 0 };
  if (c.count) parts.push(`<span class="rating-community" title="Everyone's ratings">★ <b>${c.avg.toFixed(1)}</b> · ${c.count} rating${c.count === 1 ? "" : "s"}</span>`);
  else if (long) parts.push(`<span class="rating-community muted">No ratings yet. Be the first to cook it.</span>`);
  const f = r.forYou;
  if (f && f.basis !== "you") parts.push(`<span class="rating-foryou" title="${escapeHtml(f.reason)}">For you ★ <b>${f.rating.toFixed(1)}</b>${long ? ` <span class="muted">· ${escapeHtml(f.reason)}</span>` : ""}</span>`);
  if (f && f.basis === "you") parts.push(`<span class="rating-foryou">You rated it ★ <b>${f.rating}</b></span>`);
  return parts.join(" · ");
}

/* The inventory item for an id, if it's still usable (not spoiled or missing, and not probably gone) */
function inventoryItem(invId) {
  if (!invId) return null;
  const item = state.inventory.find((i) => i.id === invId);
  return item && !["spoiled", "missing", "used"].includes(item.status) && !probablyGone(item) ? item : null;
}

/* ---- Keeping the kitchen honest ----
   People snack, cook without the app and throw things out, so the list drifts. Once an item is 2+ days past
   its usual fridge life we assume it's probably eaten or gone: it stops counting for recipes and shows up in
   a one-tap "Still have these?" check. "Still have it" keeps it for 3 more days before asking again. */
const GONE_AFTER_DAYS = 2;
const KEEP_FOR_DAYS = 3;
function daysOverdue(item) {
  if (item.dateEdited && typeof parseDay === "function" && parseDay(item.useBy)) return -daysUntil(item.useBy);
  if (!item.purchasedOn || !Number.isFinite(item.maxDays) || typeof daysSince !== "function") return null;
  return daysSince(item.purchasedOn) - item.maxDays;
}
function probablyGone(item) {
  if (!item || item.pantryItem || item.frozen || ["spoiled", "missing", "used"].includes(item.status)) return false;
  if (item.keptOn && typeof daysSince === "function" && daysSince(item.keptOn) < KEEP_FOR_DAYS) return false;
  const over = daysOverdue(item);
  return over != null && over >= GONE_AFTER_DAYS;
}
const goneItems = () => state.inventory.filter(probablyGone);

function goneCheckCard() {
  const items = goneItems();
  if (!items.length) return "";
  return `
    <div class="question-card gone-check">
      <div class="q-title">${icon("clock", "sm")} Still have these?</div>
      <p class="small-text muted">They're past their usual fridge life, so we've stopped using them in recipes. A quick tap keeps your picks accurate.</p>
      ${items.map((i) => `
        <div class="gone-row">
          <span class="gone-name">${i.emoji || ""} ${escapeHtml(i.name)}</span>
          <div class="chips">
            ${chip("Still have it", false, `answerGone('${i.id}', 'keep')`)}
            ${chip("Used it", false, `answerGone('${i.id}', 'used')`)}
            ${chip("Went bad", false, `answerGone('${i.id}', 'bad')`)}
          </div>
        </div>`).join("")}
      ${items.length > 1 ? `<button class="link" onclick="allGone()">They're all gone</button>` : ""}
    </div>`;
}
function answerGone(id, answer) {
  const item = state.inventory.find((i) => i.id === id);
  if (!item) return;
  if (answer === "keep") Object.assign(item, { keptOn: localDate(), status: "confirmed" });
  else if (answer === "bad") item.status = "spoiled";            // feeds the shelf-life learning
  else Object.assign(item, { status: "missing", goneReason: "eaten" });
  log("Inventory", `Still have these? ${item.name}: ${answer === "keep" ? "Still have it (kept 3 more days)" : answer === "bad" ? "Went bad (recorded as spoilage)" : "Used it (removed)"}`);
  render();
}
function allGone() {
  const items = goneItems();
  items.forEach((i) => Object.assign(i, { status: "missing", goneReason: "gone" }));
  log("Inventory", `Still have these? All gone: ${items.map((i) => i.name).join(", ")}`);
  render();
}

/* Ingredients for a recipe after the user's swaps / missing marks */
function currentIngredients(recipeId) {
  const mods = state.recipeMods[recipeId] || {};
  return recipeById(recipeId).ingredients.map((ing) => {
    const mod = mods[ing.key];
    if (mod && mod.status === "swapped") {
      return { ...ing, name: mod.sub.name, invId: mod.sub.invId, pantry: !!mod.sub.pantry, allergens: mod.sub.allergens || [], swappedFrom: ing.name, leftOut: mod.sub.leftOut, subWith: null };
    }
    return { ...ing, markedMissing: mod && mod.status === "missing" };
  });
}

/* Tonight's time: the spec's 25 minutes, or less if they said they only have 15 on weeknights */
function minutesTonight() {
  return { "15 min": 15, "30 min": 30, "45+ min": 45 }[state.prefs.time] || SIM.context.minutesTonight;
}

/* Measurements: "us" (cups, oz, lb, °F) or "metric" (g, ml, °C). Chosen in the quiz or on any recipe;
   until then, US for browsers set to American English and metric everywhere else. */
function unitSystem() {
  if (state.prefs.units === "us" || state.prefs.units === "metric") return state.prefs.units;
  return /^en-us$/i.test((navigator.language || "")) ? "us" : "metric";
}
function setUnits(system) {
  state.prefs.units = system;
  log("Setup", `Measurements: ${system === "us" ? "US (cups, oz, °F)" : "metric (g, ml, °C)"}`);
  render();
}
const showQty = (qty) => niceQty(typeof FFUnits !== "undefined" ? FFUnits.formatAmount(qty, unitSystem()) : qty);
/* Recipe amounts as written by TheMealDB ("1 Bulb", "2 1/2 Tbs", "To taste") → "1 bulb", "2½ tbsp", "to taste" */
const FRACTIONS = { "1/2": "½", "1/3": "⅓", "2/3": "⅔", "1/4": "¼", "3/4": "¾", "1/8": "⅛" };
function niceQty(text) {
  return String(text ?? "")
    .replace(/[A-Za-z]+/g, (w) => (/^[A-Z]{1,2}$/.test(w) ? w : w.toLowerCase()))   // keep °F, °C
    .replace(/\b(tbs|tbls|tblsp|tbl)\b\.?/g, "tbsp")
    .replace(/(\d) (\d\/\d)\b/g, (m, a, f) => (FRACTIONS[f] ? a + FRACTIONS[f] : m))
    .replace(/(^|[^\d\/])(\d\/\d)\b/g, (m, p, f) => p + (FRACTIONS[f] || f));
}
/* Ingredient names in sentence case with US spelling: "Green Chilli" → "Green chili", "Greek Yogurt" stays Greek */
const KEEP_CAPS = /^(Greek|Parmesan|Parmigiano|Reggiano|Dijon|Worcestershire|Cajun|Italian|Thai|Chinese|Mexican|French|Spanish|Japanese|Korean|Indian|English|Gruyère|Gruyere|Tabasco|Sriracha)$/;
function niceName(name) {
  const words = String(name || "").replace(/\bchillies\b/gi, "chilies").replace(/\bchilli\b/gi, "chili").split(" ");
  return words.map((w, i) => (i === 0 ? w.charAt(0).toUpperCase() + w.slice(1) : KEEP_CAPS.test(w) ? w : w.toLowerCase())).join(" ");
}
function unitsToggle() {
  const s = unitSystem();
  return `<div class="seg" role="group" aria-label="Measurements">
    <button class="${s === "us" ? "on" : ""}" aria-pressed="${s === "us"}" onclick="setUnits('us')">US</button>
    <button class="${s === "metric" ? "on" : ""}" aria-pressed="${s === "metric"}" onclick="setUnits('metric')">Metric</button></div>`;
}

/* Main ingredients a recipe was counting on from the person's groceries that are now spoiled, missing or removed */
function unavailableCount(recipeId) {
  return recipeById(recipeId).ingredients.filter((i) => !i.pantry && !i.optional && i.invId && !inventoryItem(i.invId)).length;
}
function usesUnavailable(recipeId) {
  return unavailableCount(recipeId) > 0;
}

/* If a reason line mentions food that's now spoiled, missing or removed, rewrite it from what the recipe
   still uses, so it never says something untrue. */
function displayReason(entry) {
  const text = String(entry.reason || "");
  const lower = text.toLowerCase();
  const gone = currentIngredients(entry.recipeId).filter((i) => i.invId && !inventoryItem(i.invId));
  const stale = gone.some((i) => [i.canonical, i.name].filter(Boolean).some((w) => lower.includes(String(w).toLowerCase().split(" ").pop())));
  if (!stale) return text;
  const prefix = /^(Easier|Quicker|Something different|New pick|Similar to[^:]*|No [^:]*):/.exec(text);
  const uses = currentIngredients(entry.recipeId).map((i) => inventoryItem(i.invId)).filter(Boolean);
  const order = { urgent: 0, soon: 1, week: 2, long: 3 };
  uses.sort((a, b) => order[a.urgency] - order[b.urgency]);
  const names = [...new Set(uses.map((u) => u.name.toLowerCase() + (["urgent", "soon"].includes(u.urgency) ? " expiring soon" : "")))].slice(0, 2);
  const body = names.length ? `Uses the ${names.join(" and the ")}` : `Fits your ${minutesTonight()}-minute evening`;
  return prefix ? `${prefix[0]} ${lowerFirst(body)}` : body;
}

function recipeAllergens(recipe) {
  return [...new Set(recipe.ingredients.flatMap((i) => i.allergens || []))];
}

/* Allergy rules live in lib/food.js, shared with the server and the recipe import, so the browser and the
   server can never disagree about what counts as dairy. Written-in allergies (for example "Kiwi") match by name. */
const ALLERGY_RULES = FFFood.ALLERGY_RULES;
function allergyHits(allergy, ingredients) {
  return FFFood.allergyHits(allergy, ingredients);
}

/* Allergens in a recipe, by the rules above: what the recipe AI is told about each recipe */
function recipeAllergyList(recipe) {
  const custom = state.prefs.allergies.filter((a) => !ALLERGY_RULES[a] && a !== "No allergies");
  return [...Object.keys(ALLERGY_RULES), ...custom].filter((a) => allergyHits(a, recipe.ingredients));
}

/* Specific cuisines count toward the broader one the recipe catalog uses */
const CUISINE_FAMILY = { Chinese: "Asian", Japanese: "Asian", Korean: "Asian", Thai: "Asian", Vietnamese: "Asian", Malaysian: "Asian",
  Greek: "Mediterranean", Spanish: "Mediterranean", Italian: "Mediterranean", "Middle Eastern": "Mediterranean" };
function likesCuisine(cuisine) {
  return state.prefs.cuisines.some((c) => c === cuisine || CUISINE_FAMILY[c] === cuisine);
}

/* Today's weekday from the device's clock */
function todayName() {
  return new Date().toLocaleDateString("en-US", { weekday: "long" });
}

/* What meal it's time for, from the person's own clock, so the app reads right at any hour:
   breakfast before 11, lunch until 3, an afternoon bite until 5, dinner until 10, then late night. */
function mealMoment(now = new Date()) {
  const h = now.getHours() + now.getMinutes() / 60;
  if (h >= 5 && h < 11) return { key: "breakfast", heading: "Breakfast", when: "this morning", label: "for breakfast" };
  if (h >= 11 && h < 15) return { key: "lunch", heading: "Lunch", when: "for lunch", label: "for lunch" };
  if (h >= 15 && h < 17) return { key: "afternoon", heading: "This afternoon", when: "this afternoon", label: "for later today" };
  if (h >= 17 && h < 22) return { key: "dinner", heading: "Tonight", when: "tonight", label: "for tonight" };
  return { key: "late", heading: "Late-night bite", when: "tonight", label: "for a late bite" };
}

/* Today's date on the device, as YYYY-MM-DD in local time (not UTC) */
function localDate() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/* Simple rule for grocery match %: share of main ingredients you have, minus 10 per missing optional one.
   Pantry staples always count as on hand; ingredients left out don't count. */
function matchPercent(recipeId) {
  const ings = currentIngredients(recipeId).filter((i) => !i.pantry && !i.leftOut);
  const required = ings.filter((i) => !i.optional);
  const have = (i) => !i.markedMissing && inventoryItem(i.invId);
  const base = required.length ? (100 * required.filter(have).length) / required.length : 100;
  const optionalMissing = ings.filter((i) => i.optional && !have(i)).length;
  return Math.max(0, Math.round(base - 10 * optionalMissing));
}

function expiringNames() {
  return state.inventory.filter((i) => inventoryItem(i.id) && ["urgent", "soon"].includes(i.urgency)).map((i) => i.name.toLowerCase());
}

/* Replace the home list and log every recipe shown, with its context */
function showRecipes(list, { mode, title, subtitle, why }) {
  const seen = new Set();
  list = sortBySpoilageThenMatch(list.filter((e) => recipeById(e.recipeId) && !seen.has(e.recipeId) && seen.add(e.recipeId)));   // food going off first, then best match; no repeats
  Object.assign(state.home, { list, mode, title, subtitle, highlight: null });
  // Remember where each shown recipe came from, so a cooked meal can be linked to its recommendation
  state.recFrom = state.recFrom || {};
  for (const e of list) state.recFrom[e.recipeId] = { source: mode, recId: mode === "tonight" ? state.home.recId || null : null };
  const ctx = `${todayName()}, ${minutesTonight()} min tonight, expiring soon: ${expiringNames().join(", ") || "none"}`;
  const cards = list.map((e) => {
    const r = recipeById(e.recipeId);
    return `${r.name} (${matchPercent(e.recipeId)}% match, ${r.minutes} min, predicted ${r.predictedRating}; reason: "${displayReason(e)}")`;
  });
  log("AI", `${why}: showed ${list.length} recipes [context: ${ctx}]\n${cards.map((c, i) => `${i + 1}. ${c}`).join("\n")}`);
}

function setupProgress(step) {
  if (state.setupDone) return "";             // returning to add groceries or edit tastes: no setup bar
  const total = 5;
  return `<div class="setup-progress"><span>Setup · step ${step} of ${total}</span>
    <div class="bar"><div style="width:${(step / total) * 100}%"></div></div></div>`;
}

/* =========================== 5. SCREENS =========================== */
const screens = {};

/* ---- While account.js finds out who is signed in ---- */
screens.loading = () => `
  <div class="loading-screen"><div class="spinner"></div><p class="muted center">Loading your kitchen...</p></div>`;

/* ---- Step 1a: Welcome + honest expectations ---- */
screens.welcome = () => `
  <div class="welcome">
    <div class="welcome-hero"></div>
    <h1>Cook what you have, before it goes bad.</h1>
    <p class="lead">Recipes from your groceries, soonest-to-spoil first.</p>
    <h3 class="section-label">Before we start</h3>
    ${expectationCard("both")}
    <p class="muted center small-text">Setup takes about 2 minutes and only happens once.</p>
    <button class="btn primary block" onclick="startSetup()">Get started</button>
    <button class="btn ghost block" onclick="openHelp('welcome')">How FridgeFit works</button>
  </div>`;

/* ---- Step 1b: Preferences quiz (allergies required) ---- */
screens.quizPrefs = () => {
  const p = state.prefs;
  const q = SIM.quiz;
  const quote = (o) => o.replace(/\\/g, "\\\\").replace(/'/g, "\\'").replace(/"/g, "&quot;");
  const multi = (field, options) =>
    options.map((o) => chip(o, p[field].includes(o), `toggleMulti('${field}', '${quote(o)}')`)).join("");
  const single = (field, options, cls = "") =>
    options.map((o) => chip(o, p[field] === o, `pickSingle('${field}', '${quote(o)}')`, cls)).join("");
  // Built-in options plus anything the user wrote in, in alphabetical order. "No allergies" stays last.
  const sorted = (field) => {
    const none = { allergies: "No allergies", dislikes: "No dislikes" }[field];
    const all = [...new Set([...q[field], ...(p.custom[field] || [])])].filter((o) => o !== none);
    return all.sort((a, b) => a.localeCompare(b)).concat(none ? [none] : []);
  };
  const writeIn = (field, placeholder) => `
    <div class="write-in">
      <input id="writeIn-${field}" placeholder="${placeholder}" onkeydown="if (event.key === 'Enter') addWriteIn('${field}')">
      <button class="btn ghost small" onclick="addWriteIn('${field}')">Add</button>
    </div>`;
  return `
    ${setupProgress(1)}
    <h2>Tell us your preferences</h2>
    <p class="muted">Tap all that apply. You can change these later.</p>

    <div class="quiz-block"><h4>Cuisines you like</h4><p class="hint">Tap all that apply.</p>${cuisinePicker()}</div>
    <div class="quiz-block"><h4>Dislikes <span class="optional">Optional</span></h4>
      <p class="hint">Foods you'd rather not see in recipes.</p>
      ${tagPicker("dislikes", "For example, mushrooms")}
    </div>
    <div class="quiz-block allergy" id="allergyBlock">
      <h4>Allergies <span class="optional">Optional</span></h4>
      <p class="hint">Add ingredients you need to avoid in recipes, swaps, and substitutions.</p>
      ${tagPicker("allergies", "For example, peanuts")}
    </div>
    <div class="quiz-block" id="dietBlock">
      <h4>Dietary needs <span class="optional">Optional</span></h4>
      <p class="hint">Recipes and swaps always follow these. Pick any that apply, or none.</p>
      <div class="chips">${FFFood.DIET_OPTIONS.map((d) => chip(d === "Low-carb" ? "Low-carb (preference)" : d, (p.diets || []).includes(d), `toggleDiet('${d}')`)).join("")}</div>
      ${(p.diets || []).map((d) => FFFood.dietNote(d)).filter(Boolean).map((n) => `<p class="hint">${escapeHtml(n)}</p>`).join("")}
    </div>
    <div class="quiz-block"><h4>Cooking skill</h4><div class="chips one-line">${single("skill", q.skills, "no-check")}</div></div>
    <div class="quiz-block"><h4>Time on weeknights</h4><div class="chips">${single("time", q.times)}</div></div>
    <div class="quiz-block"><h4>Weekly food budget</h4><div class="chips">${single("budget", q.budgets)}</div></div>
    <div class="quiz-block"><h4>Measurements</h4><p class="hint">How recipe amounts and oven temperatures are shown. You can switch on any recipe.</p>
      <div class="chips">${chip("US (cups, oz, °F)", unitSystem() === "us", "setUnits('us')")}${chip("Metric (g, ml, °C)", unitSystem() === "metric", "setUnits('metric')")}</div></div>

    <button class="btn primary block" onclick="finishPrefs()">Continue</button>`;
};

/* ---- Step 1c: Yes / No on 8 example recipes ---- */
/* The dishes come from the real catalog, picked for the answers on the previous page: mostly the cuisines
   they chose, nothing with their allergies, diets or dislikes (/api/recipes/taste). They're kept in prefs
   (tasteDishes) so the answers still mean something after a reload. Offline or simulated: 8 built-in dishes. */
const tasteDishes = () => (state.prefs.tasteDishes && state.prefs.tasteDishes.length ? state.prefs.tasteDishes : SIM.exampleRecipes);
const prefsKey = () => JSON.stringify([state.prefs.cuisines, state.prefs.dislikes, state.prefs.allergies, state.prefs.diets]);
async function loadTasteDishes() {
  if (!BACKEND.available || state.tasteLoading) return;
  if (state.prefs.tasteDishes && state.prefs.tasteDishesFor === prefsKey()) return;
  state.tasteLoading = true;
  try {
    const data = await recipeRequest("/api/recipes/taste", {});
    const dishes = (data.results || []).map((e) => data.recipes[e.recipeId]).filter(Boolean)
      .map((r) => ({ id: r.id, name: r.name, cuisine: r.cuisine, image: r.image, emoji: r.emoji, bg: r.bg }));
    if (dishes.length >= 4) {
      const keep = new Set(dishes.map((d) => d.id));
      for (const id of Object.keys(state.tasteAnswers)) if (!keep.has(id)) delete state.tasteAnswers[id];   // old dishes
      Object.assign(state.prefs, { tasteDishes: dishes, tasteDishesFor: prefsKey() });
      log("Setup", `Example dishes picked for your answers: ${dishes.map((d) => `${d.name} (${d.cuisine})`).join(", ")}`);
    }
  } catch (error) {
    log("Setup", `Couldn't load tailored example dishes, showing the standard ones (${error.message})`);
  }
  if (state.prefs.tasteDishesFor !== prefsKey()) Object.assign(state.prefs, { tasteDishes: null, tasteDishesFor: prefsKey() });   // fall back, don't retry in a loop
  state.tasteLoading = false;
  render();
}
function tasteExamples() {
  if (state.prefs.tasteDishes && state.prefs.tasteDishes.length) return state.prefs.tasteDishes;   // already tailored on the server
  const p = state.prefs;
  const allergies = (p.allergies || []).filter((a) => !/^No allergies$/i.test(a));
  return SIM.exampleRecipes.filter((r) => {
    const ings = (r.ingredients || []).map((name) => ({ name }));
    if (allergies.some((a) => FFFood.allergyHits(a, ings))) return false;
    return !(p.diets || []).some((d) => FFFood.dietBlocks(d, { name: r.name, ingredients: ings }));
  });
}
screens.quizTaste = () => {
  if (BACKEND.available && state.prefs.tasteDishesFor !== prefsKey()) {
    loadTasteDishes();
    return `${setupProgress(2)}<h2>Would you make these?</h2><p class="muted">Picking dishes that fit what you told us...</p><div class="spinner center-spinner"></div>`;
  }
  const examples = tasteExamples();
  const tiles = examples.map((r) => {
    const a = state.tasteAnswers[r.id];
    return `
      <div class="taste-tile ${a ? "answered-" + a : ""}">
        <div class="taste-emoji" ${r.image ? `style="background-image:url('${escapeHtml(r.image)}/medium')" role="img" aria-label="${escapeHtml(r.name)}"` : ""}>${r.image ? "" : escapeHtml(r.cuisine)}</div>
        <div class="taste-name">${escapeHtml(r.name)}</div>
        <div class="taste-cuisine">${r.cuisine}</div>
        <div class="taste-buttons">
          <button class="yn yes ${a === "yes" ? "on" : ""}" onclick="answerTaste('${r.id}','yes')">Yes</button>
          <button class="yn no ${a === "no" ? "on" : ""}" onclick="answerTaste('${r.id}','no')">No</button>
        </div>
      </div>`;
  }).join("");
  return `
    ${setupProgress(2)}
    <h2>Would you make these?</h2>
    <p class="muted">Picked from the cuisines you chose, without anything you said you can't or won't eat. Tap Yes or No so day-one suggestions fit your taste.</p>
    ${expectationCard("learn")}
    <div class="taste-grid">${tiles}</div>
    <p class="muted center">${examples.filter((r) => state.tasteAnswers[r.id]).length} of ${examples.length} answered</p>
    <button class="btn primary block" onclick="finishTaste()">Continue</button>`;
};

/* ---- Step 1d: Add groceries (receipt first, fridge photo optional) ---- */
/* "Add your groceries" is a hub: after each receipt, photo or Gmail scan the user comes back here,
   sees what each source added, and can add another source before reviewing the full list. */
function sourceCard({ key, keys, icon, title, hint, onclick, badge }) {
  // One card can stand for several ways in (a receipt photo, screenshot or pasted text)
  const parts = (keys || [key]).map((k) => (state.sourcesDone || {})[k]).filter(Boolean);
  const done = parts.length ? { items: parts.reduce((n, p) => n + (p.items || 0), 0), note: parts.map((p) => p.note).join(" ") } : null;
  const status = done ? `<span class="badge done">${done.items} added</span>` : badge ? `<span class="badge ${badge.cls}">${badge.text}</span>` : "";
  return `
  <button class="option-card ${done ? "is-done" : ""}" onclick="${onclick}">
    <span class="option-icon">${ICONS[icon] ? window.icon(icon) : icon}</span>
    <span><b>${done ? title.again : title.first}</b><small>${done ? done.note : hint}</small></span>
    ${status}
  </button>`;
}

screens.addGroceries = () => {
  const real = BACKEND.mode === "real";
  const count = state.inventory.filter((i) => !["spoiled", "missing", "used"].includes(i.status)).length;
  return `
  ${setupProgress(3)}
  <h2>Add your groceries</h2>
  <p class="muted">${count
    ? "Add from as many places as you like. Each one fills in what the others missed."
    : `Use a receipt or a photo of your fridge, whichever is easier. Either one works on its own, and you can add both. ${SIM.pantryNote}`}</p>
  ${photoSummary()}
  ${sourceCard({ key: "receipt", keys: ["receipt", "paste"], icon: "receipt", onclick: "snapReceipt()",
    title: { first: "Add a receipt", again: "Add another receipt" },
    hint: real ? "A photo of a paper receipt, a screenshot of an order email or app, or paste the text. Gives us the exact purchase date." : "Fastest way to start. Uses a sample receipt in this prototype.",
    badge: null })}
  ${sourceCard({ key: "photo", icon: "camera", onclick: "snapFridge()",
    title: { first: "Snap your fridge or pantry", again: "Add another photo" },
    hint: real ? "No receipt needed. Snap the shelves (and drawers or door if you like). AI lists what it sees and asks about anything it can't tell." : "Optional extra, not required.",
    badge: real ? null : { cls: "light", text: "Optional" } })}
  ${typeof emailSourceCards === "function" ? emailSourceCards(real) : ""}
  ${!real || GMAIL.allowed ? sourceCard({ key: "email", icon: "mail", onclick: "connectEmail()",
    title: { first: "Connect Gmail", again: "Scan Gmail again" },
    hint: real ? "Finds grocery receipts and orders from the last 3 weeks. Read-only." : "Simulated: no real account is connected.",
    badge: real && BACKEND.accounts !== "local" ? { cls: "light", text: "Beta" } : null })
    : gmailRequestCard()}
  ${count
    ? `<button class="btn primary block" onclick="go('perishables')">Review my ${count} item${count === 1 ? "" : "s"}</button>`
    : expectationCard("estimate")}`;
};

/* ---- Step 1e: Sample receipt → AI reads it → unclear line question ---- */
screens.receipt = () => {
  const r = AI.readReceipt();
  const scanned = state.receiptStage === "scanned";
  const lines = r.lines.map((l) => {
    let note = "";
    if (scanned) {
      if (l.kind === "perishable") note = `<span class="rnote ok">Perishable</span>`;
      if (l.kind === "pantry") note = `<span class="rnote pantry">Pantry staple, assumed on hand</span>`;
      if (l.kind === "unclear") {
        note = state.unclearAnswer && state.unclearAnswer !== "no"
          ? `<span class="rnote ok">${state.unclearAnswer === "yes" ? "Confirmed" : "Corrected"} by you</span>`
          : `<span class="rnote unclear">Unclear</span>`;
      }
    }
    return `<div class="rline ${scanned && l.kind === "unclear" && (!state.unclearAnswer || state.unclearAnswer === "no") ? "flag" : ""}">
      <span>${l.raw}</span><span>${l.price}</span>${note}</div>`;
  }).join("");

  const uq = AI.unclearLineQuestion();
  let question = "";
  if (scanned && !state.unclearAnswer) {
    question = `
      <div class="question-card">
        <div class="q-title">Quick question</div>
        <p class="q-text">${uq.question}</p>
        <div class="row">
          <button class="btn primary" onclick="answerUnclear('yes')">Yes</button>
          <button class="btn ghost" onclick="answerUnclear('no')">No</button>
        </div>
      </div>`;
  } else if (scanned && state.unclearAnswer === "no") {
    question = `
      <div class="question-card">
        <div class="q-title">What is "${uq.raw}"?</div>
        <div class="chips">${uq.alternatives.map((a) => chip(a, false, `answerUnclear('${a}')`)).join("")}</div>
        <button class="link" onclick="answerUnclear('yes')">Actually, yes: it's ${uq.guess.toLowerCase()}</button>
      </div>`;
  }

  return `
    ${setupProgress(4)}
    <h2>Snap a receipt</h2>
    <p class="muted">${scanned ? "Here's what we read. Pantry staples are skipped." : "This prototype uses a sample receipt photo."}</p>
    <div class="receipt ${state.receiptStage === "scanning" ? "scanning" : ""}">
      <div class="receipt-head"><b>${r.store}</b><span>${r.when}</span></div>
      ${lines}
      <div class="rline total"><span>TOTAL</span><span>${r.total}</span></div>
      ${state.receiptStage === "scanning" ? `<div class="scan-overlay"><div class="spinner"></div>Reading your receipt...</div>` : ""}
    </div>
    ${state.receiptStage === "preview" ? `<button class="btn primary block" onclick="scanReceipt()">${icon("camera")}Use sample receipt photo</button>` : ""}
    ${question}
    ${scanned && state.unclearAnswer && state.unclearAnswer !== "no"
      ? `<button class="btn primary block" onclick="go('perishables')">See my perishables</button>` : ""}`;
};

/* ---- Step 1f: Perishables with estimated freshness; confirm / correct / remove ---- */
screens.perishables = () => {
  const groups = ["Produce", "Meat", "Dairy", "Other", "Pantry"];
  const body = groups.map((g) => {
    // Only food that's still in the kitchen: used, gone-bad and gone items drop off the list
    const items = state.inventory.filter((i) => i.category === g && inventoryItem(i.id));
    if (!items.length) return "";
    return `<h4 class="group-title">${g}</h4>` + items.map(perishableRow).join("");
  }).join("");
  const usedUp = state.inventory.filter((i) => i.status === "used").map((i) => i.name);
  return `
    ${setupProgress(5)}
    <h2>${state.setupDone ? "Kitchen" : "Your perishables"}</h2>
    <p class="muted">Freshness is an estimate. Confirm, correct, or remove anything that's off.</p>
    ${state.setupDone ? `<button class="btn primary block" onclick="openAddSheet()">${icon("plus")}Add groceries</button>` : ""}
    ${goneCheckCard()}
    ${state.setupDone ? "" : expectationCard("estimate")}
    ${body || `<p class="muted center">No perishables left. Add groceries to get suggestions.</p>`}
    ${usedUp.length ? `<p class="small-text muted">Used in your cooking: ${escapeHtml(usedUp.join(", "))}</p>` : ""}
    ${addItemForm()}
    <div class="note-card">${icon("jar")}<span>${SIM.pantryNote}</span></div>
    <button class="btn primary block" onclick="savePerishables()">${state.setupDone ? "Save and update my recipes" : "Save and see my recipes"}</button>`;
};

/* Add something the receipt or photo missed. The user says roughly when it needs using. */
const ADD_WHEN = {
  urgent: { label: "In 1 to 2 days", freshness: "You said: use within 1 to 2 days", minDays: 1, maxDays: 2 },
  soon: { label: "In a few days", freshness: "You said: use within a few days", minDays: 3, maxDays: 4 },
  week: { label: "A week or more", freshness: "You said: good for a week or more", minDays: 7, maxDays: 10 },
};

function addItemForm() {
  const a = state.adding;
  if (!a) return `<button class="btn ghost block" onclick="state.adding={when:'soon'}; render()">${icon("plus")}Add an item</button>`;
  return `
    <div class="item-row editing add-item">
      <div class="edit-fields">
        <label>What is it?<input id="addName" placeholder="e.g. Bell peppers" value="${escapeHtml(a.name || "")}"></label>
        <label>Amount<input id="addQty" placeholder="e.g. 2" value="${escapeHtml(a.qty || "")}"></label>
        <span class="small-text muted">When does it need using?</span>
        <div class="chips">${Object.keys(ADD_WHEN).map((k) => chip(ADD_WHEN[k].label, a.when === k, `pickAddWhen('${k}')`)).join("")}</div>
        <div class="row">
          <button class="btn primary small" onclick="saveAddedItem()">Add</button>
          <button class="btn ghost small" onclick="state.adding=null; render()">Cancel</button>
        </div>
      </div>
    </div>`;
}

/* ---- Adding groceries: the "Add groceries" buttons on Today and Kitchen open this sheet ---- */
function openAddSheet() {
  state.addSheet = true;
  log("Setup", `Opened "Add groceries" from ${state.screen === "perishables" ? "Kitchen" : state.screen === "home" ? "Today" : state.screen}`);
  renderAddSheet();
}
function closeAddSheet() {
  state.addSheet = false;
  renderAddSheet();
}
// Each choice closes the sheet, then runs the same flow as the Add groceries page
function addVia(how) {
  state.addSheet = false;
  log("Setup", `Add groceries → ${{ photo: "Snap fridge or pantry", receipt: "Receipt or screenshot", paste: "Paste receipt text", type: "Type it in", more: "More ways" }[how]}`);
  if (how === "photo") return snapFridge(), renderAddSheet();
  if (how === "receipt") return snapReceipt();
  if (how === "paste") return pasteReceipt();
  if (how === "more") return go("addGroceries");
  // Type it in: the add-item form on the Kitchen page, opened and in view
  state.adding = state.adding || { when: "soon" };
  go("perishables");
  const field = document.getElementById("addName");
  if (field) { field.scrollIntoView({ block: "center" }); field.focus(); }
}
function renderAddSheet() {
  const el = document.getElementById("addSheet");
  if (!el) return;
  const open = !!state.addSheet && state.setupDone;
  el.classList.toggle("show", open);
  if (!open) { el.innerHTML = ""; return; }
  const real = BACKEND.mode === "real";
  const row = (how, ic, title, hint) => `<button class="add-option" onclick="addVia('${how}')"><span class="option-icon">${icon(ic)}</span>
    <span><b>${title}</b><small>${hint}</small></span><span class="chev">${icon("chev")}</span></button>`;
  el.innerHTML = `
    <div class="add-backdrop" onclick="closeAddSheet()"></div>
    <div class="add-panel">
      <div class="add-head"><h3>Add groceries</h3><button class="icon-btn" onclick="closeAddSheet()" aria-label="Close">${icon("x")}</button></div>
      ${row("photo", "camera", "Snap your fridge or pantry", real ? "AI spots the food and asks about anything unclear" : "Simulated in this demo")}
      ${row("receipt", "receipt", "Receipt or screenshot", real ? "A paper receipt, or a screenshot of an order" : "Uses a sample receipt in this demo")}
      ${real ? row("paste", "clipboard", "Paste receipt text", "From an order email or e-receipt") : ""}
      ${row("type", "pencil", "Type it in", "One item, by hand")}
      ${real ? `<button class="link" onclick="addVia('more')">More ways: email, forwarding, Outlook</button>` : ""}
    </div>`;
}

/* Today: a nudge only when it matters. The kitchen is low (3 or fewer fresh items), or nothing new has been
   added in 5+ days. "Not now" hides it until the app is opened again. */
const LOW_KITCHEN = 3;
const STALE_DAYS = 5;
function kitchenNudge() {
  if (!state.setupDone || state.home.mode !== "tonight" || state.nudgeDismissed) return "";
  const gone = goneItems().length;
  if (gone) return `
    <div class="nudge-card">
      <div><b>${gone} item${gone === 1 ? "" : "s"} may be used up or gone</b><small>They're past their usual fridge life. A quick check keeps tonight's picks accurate.</small></div>
      <div class="row">
        <button class="btn primary small" onclick="logNudge('gone'); go('perishables')">Check now</button>
        <button class="link" onclick="logNudge('dismiss'); state.nudgeDismissed = true; render()">Not now</button>
      </div>
    </div>`;
  const fresh = state.inventory.filter((i) => inventoryItem(i.id) && !i.pantryItem);
  if (!fresh.length) return "";        // an empty kitchen has its own message in the recipe list
  const newest = Math.min(...fresh.map((i) => (i.purchasedOn && typeof daysSince === "function" ? daysSince(i.purchasedOn) : 0)));
  const low = fresh.length <= LOW_KITCHEN;
  const stale = newest >= STALE_DAYS;
  if (!low && !stale) return "";
  const title = low ? `Only ${fresh.length} fresh item${fresh.length === 1 ? "" : "s"} in your kitchen` : `Nothing new added in ${newest} days`;
  return `
    <div class="nudge-card">
      <div><b>${title}</b><small>Add what you've bought so tonight's picks use what you really have.</small></div>
      <div class="row">
        <button class="btn primary small" onclick="logNudge('photo'); addVia('photo')">${icon("camera", "sm")}Snap fridge</button>
        <button class="btn ghost small" onclick="logNudge('receipt'); addVia('receipt')">${icon("receipt", "sm")}Receipt</button>
        <button class="link" onclick="logNudge('dismiss'); state.nudgeDismissed = true; render()">Not now</button>
      </div>
    </div>`;
}
function logNudge(choice) {
  log("Setup", `Kitchen nudge on Today: ${choice === "dismiss" ? "Not now" : choice === "photo" ? "Snap fridge" : choice === "gone" ? "Check now (probably gone items)" : "Receipt"}`);
}

function pickAddWhen(k) {
  state.adding = { when: k, name: document.getElementById("addName").value, qty: document.getElementById("addQty").value };
  render();
}

/* An item the user named themselves. Recipes match it by its standard name. (In the plain-file demo,
   one of the 6 demo foods gets the demo id so the built-in recipes can count it.) */
function makeUserItem(name, qty, when, note) {
  const words = { spinach: /spinach/i, tomatoes: /tomato/i, chicken: /chicken/i, feta: /feta/i, yogurt: /yog(h)?urt/i, eggs: /\beggs?\b/i };
  const knownId = BACKEND.available ? null : Object.keys(words).find((k) => words[k].test(name) && !state.inventory.some((i) => i.id === k));
  const known = knownId ? SIM.perishables.find((p) => p.id === knownId) : null;
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "food";
  return {
    id: knownId || `item-${slug}-${Date.now().toString(36)}`,
    name,
    qty,
    canonical: FFFood.standardName(name),
    purchasedOn: localDate(),
    minDays: ADD_WHEN[when].minDays,
    maxDays: ADD_WHEN[when].maxDays,
    freshnessSource: "you",
    emoji: known ? known.emoji : (typeof foodIcon === "function" ? foodIcon(name, "Other") : "🍱"),
    category: known ? known.category : "Other",
    freshness: ADD_WHEN[when].freshness,
    urgency: when,
    confidence: note,
    highRisk: known ? known.highRisk : FFFood.isHighRisk(name),
    status: "confirmed",
    source: "user",
  };
}

function saveAddedItem() {
  const name = document.getElementById("addName").value.trim();
  const qty = document.getElementById("addQty").value.trim() || "some";
  if (!name) return toast("Type what the item is first.");
  const when = state.adding.when || "soon";
  state.inventory.push(makeUserItem(name, qty, when, "Added by you"));
  log("Inventory", `Added ${name} (${qty}) by hand, needs using: ${ADD_WHEN[when].label.toLowerCase()}`);
  state.adding = null;
  render();
}

function perishableRow(item) {
  if (state.editingItem === item.id) {
    return `
      <div class="item-row editing">
        <span class="item-emoji">${item.emoji}</span>
        <div class="edit-fields">
          <label>Name<input id="editName" value="${escapeHtml(item.name)}"></label>
          <label>Amount<input id="editQty" value="${escapeHtml(item.qty)}"></label>
          ${item.pantryItem ? "" : `
          <label>Use by<input type="date" id="editUseBy" value="${escapeHtml(useByDate(item))}" ${item.frozen ? "disabled" : ""}></label>
          <label class="check-row"><input type="checkbox" id="editFrozen" ${item.frozen ? "checked" : ""} onchange="document.getElementById('editUseBy').disabled = this.checked"> In the freezer <span class="small-text muted">(keeps about 3 months)</span></label>
          <span class="small-text muted">${item.frozen ? "Untick the freezer box once it's thawed. We'll give it 3 days, and you can change the date." : "Change the date if the label says something different, or if you know it's good for longer."}</span>`}
          <div class="row">
            <button class="btn primary small" onclick="saveCorrection('${item.id}')">Save</button>
            <button class="btn ghost small" onclick="state.editingItem=null; render()">Cancel</button>
          </div>
        </div>
      </div>`;
  }
  const confirmed = item.status === "confirmed" || item.status === "corrected";
  return `
    <div class="item-row">
      <span class="item-emoji">${item.emoji}</span>
      ${typeof isCloseUp === "function" && isCloseUp(item.thumb) ? `<button class="item-thumb ${state.zoomItem === item.id ? "big" : ""}" onclick="state.zoomItem = state.zoomItem === '${item.id}' ? null : '${item.id}'; render()" aria-label="See ${escapeHtml(item.name)} in your photo" title="Tap to zoom"><img src="${item.thumb}" alt=""></button>` : ""}
      <div class="item-main">
        <div class="item-name">${escapeHtml(item.name)} <span class="qty">· ${escapeHtml(item.qty)}</span></div>
        <span class="fresh-tag ${item.urgency}">${item.freshness}</span>
        <div class="confidence">${confirmed ? "Confirmed by you" : item.source ? item.confidence : "AI: " + item.confidence}</div>
      </div>
      <div class="item-actions">
        <button class="icon-btn ${confirmed ? "done" : ""}" title="Confirm" aria-label="Confirm" onclick="confirmItem('${item.id}')">${icon("check")}</button>
        <button class="icon-btn" title="Correct" aria-label="Correct" onclick="state.editingItem='${item.id}'; render()">${icon("pencil")}</button>
        <button class="icon-btn danger" title="Remove" aria-label="Remove" onclick="removeItem('${item.id}')">${icon("x")}</button>
      </div>
    </div>`;
}

/* ---- Step 2 & 4: Home: search, filter chips, suggested recipe cards ---- */
screens.home = () => {
  const h = state.home;
  const chips = (BACKEND.available ? CATALOG_CHIPS : SIM.filterChips).map((c) => chip(c, h.chip === c, `tapFilterChip('${c}')`, "filter")).join("");
  const cards = h.loading
    ? `<div class="loading-card"><div class="spinner"></div><span>${h.mode === "tonight" ? `Picking recipes ${mealMoment().label} from what you have...` : "Searching recipes..."}</span></div>`
    : h.error
      ? `<div class="notice warn">${escapeHtml(h.error)}</div><button class="btn ghost block" onclick="state.tonight = null; state.home.error = null; showTonight('Retried'); render()">Try again</button>`
      : h.list.length
        ? sortedForShow(h.list).map(recipeCard).join("")
        : h.mode === "tonight" && !state.inventory.some((i) => inventoryItem(i.id))
          ? `<div class="notice">Your grocery list is empty, so there's nothing to cook around yet. <button class="link" onclick="openAddSheet()">Add groceries</button></div>`
          : `<p class="muted center">No recipes match that yet. Try another search or chip.</p>`;
  const pending = BACKEND.available && state.pendingFollowUp;
  return `
    <div class="greeting with-action">
      <div>
        <span class="eyebrow">${todayName()} · ${minutesTonight()} min to cook</span>
        <h1>${mealMoment().heading}</h1>
      </div>
      <button class="btn ghost small add-groceries-btn" onclick="openAddSheet()">${icon("plus", "sm")}Add groceries</button>
    </div>
    ${pending ? `
      <button class="followup-card" onclick="openFollowUp(state.pendingFollowUp)">
        <span class="notif-icon">${icon("bell")}</span>
        <span><b>How was the ${escapeHtml(pending.recipeName || "meal")}?</b><small>Rate it and tell us what's left. It makes tomorrow's picks better.</small></span>
        <span class="chev">${icon("chev")}</span>
      </button>` : ""}
    ${kitchenNudge()}
    <form class="search" onsubmit="event.preventDefault(); runSearch()">
      ${icon("search")}
      <input id="searchBox" type="search" enterkeyhint="search" placeholder="Search recipes or ingredients" value="${escapeHtml(h.query)}">
      ${h.query ? `<button class="btn ghost small" type="submit">Search</button>` : ""}
    </form>
    ${useSoonStrip()}
    <div class="chips filter-chips">${chips}</div>
    <div class="list-head">
      <div><h3>${escapeHtml(h.title)}</h3>${(() => { const sub = h.sort && h.sort !== "best" ? SORTS[h.sort].desc : h.subtitle; return sub ? `<p class="muted small-text">${escapeHtml(sub)}</p>` : ""; })()}${hiddenMatchesNote(h)}</div>
      ${h.mode !== "tonight" ? `<button class="link" onclick="backToTonight()">Back to tonight</button>` : ""}
    </div>
    ${h.list.length > 1 && !h.loading ? `<div class="sort-row"><span class="small-text muted">Sort</span><div class="chips filter-chips">${Object.entries(SORTS).map(([k, s]) => chip(s.label, (h.sort || "best") === k, `setSort('${k}')`, "filter")).join("")}</div></div>` : ""}
    ${cards}`;
};

/* Short freshness for tight spaces: "Estimated: use within 1-2 days" → "1-2 days" */
function shortFreshness(text) {
  const t = String(text || "").replace(/^(Estimated|You said):\s*/i, "").replace(/^use within\s*/i, "");
  return t.charAt(0).toUpperCase() + t.slice(1);
}

/* Home: the perishables that need using first, so the app's main promise is visible up front */
function useSoonStrip() {
  const order = { urgent: 0, soon: 1, week: 2, long: 3 };
  const have = state.inventory.filter((i) => inventoryItem(i.id));
  const soon = have.filter((i) => ["urgent", "soon"].includes(i.urgency)).sort((a, b) => order[a.urgency] - order[b.urgency]);
  const head = `<div class="list-head"><h3 style="font-size:13.5px">${soon.length ? "Use soon" : "Your kitchen"}</h3>
    <button class="link" onclick="go('${have.length ? "perishables" : "addGroceries"}')">${have.length ? `All ${have.length} items` : "Add groceries"}</button></div>`;
  if (!soon.length) return `<div class="soon-wrap">${head}<span class="soon-empty">${have.length ? "Nothing is close to its date. Nice." : "No groceries yet."}</span></div>`;
  return `<div class="soon-wrap">${head}<div class="soon-strip">${soon.map((i) => `
    <button class="soon-item" onclick="runSearchFor('${escapeHtml(i.name).replace(/'/g, "\\'")}')"><b>${escapeHtml(i.name)}</b><span class="fresh-tag ${i.urgency}">${escapeHtml(shortFreshness(i.freshness))}</span></button>`).join("")}</div></div>`;
}

function runSearchFor(text) {
  state.home.query = text;
  render();
  const box = document.getElementById("searchBox");
  if (box) box.value = text;
  runSearch();
}

/* ---- Cookbook tab: recipes saved to cook later, and meals you cooked and saved ---- */
screens.saved = () => {
  const savedIds = state.saved.filter((id) => recipeById(id));
  // Each saved recipe: tap to open it, and add what's missing to the shopping list right here
  const row = (id, sub) => {
    const r = recipeById(id);
    const need = typeof missingForRecipe === "function" ? missingForRecipe(id) : [];
    const notYet = need.filter((i) => !(typeof onShoppingList === "function" && onShoppingList(i.name)));
    const action = !need.length
      ? `<span class="saved-status good">${icon("check", "sm")}You have everything</span>`
      : !notYet.length
        ? `<button class="saved-status listed" onclick="go('shopping')">${icon("check", "sm")}On your shopping list</button>`
        : `<button class="btn ghost small" onclick="addRecipeToShopping('${id}')">${icon("clipboard")}Add ${notYet.length} missing to list</button>`;
    return `<div class="saved-item">
      <button class="saved-row" onclick="openRecipe('${id}')">
        ${recipeThumb(r, "saved-emoji")}
        <span><b>${escapeHtml(r.name)}</b><small>${sub}</small></span><span class="chev">${icon("chev")}</span></button>
      <div class="saved-actions">${action}<button class="btn primary small" onclick="openRecipe('${id}')">Cook</button></div>
    </div>`;
  };
  const cooked = (state.cookbook || []).filter((m) => m.recipeId && recipeById(m.recipeId));
  return `
    <h2>Cookbook</h2>
    ${typeof myRecipesSection === "function" ? myRecipesSection() : ""}
    ${savedIds.length || cooked.length || (typeof myRecipes !== "undefined" && myRecipes.ids.length) ? "" : `
      <div class="empty-state"><div class="icon-hero">${icon("book")}</div><h3>Your cookbook is empty</h3>
        <p class="muted">Tap Save to cookbook on any recipe to keep it here for another night.</p></div>`}
    ${savedIds.length ? `<h4 class="group-title">Want to cook · ${savedIds.length}</h4>` + savedIds.map((id) => row(id, `${recipeById(id).minutes} min · ${toBuyCount(id) ? `${toBuyCount(id)} to buy` : "have everything"}`)).join("") : ""}
    ${cooked.length ? `<h4 class="group-title">You've cooked · ${cooked.length}</h4>` + cooked.map((m) => row(m.recipeId, "Cooked and saved")).join("") : ""}`;
};

/* Filter chips that match tags the real catalog actually has */
const CATALOG_CHIPS = ["30 min", "15 min", "Vegetarian", "Spicy", "Chicken", "Pasta", "Seafood", "Italian", "Mexican", "Indian", "Asian", "Mediterranean"];

/* The recipe's photo when it has one (catalog recipes), otherwise its emoji on a colored square */
function recipeThumb(r, cls) {
  return r.image
    ? `<div class="${cls} photo" style="background-image:url('${escapeHtml(r.image)}${cls === "recipe-img" || !/themealdb\.com/i.test(r.image) ? "" : "/preview"}')" role="img" aria-label="${escapeHtml(r.name)}"></div>`
    : `<div class="${cls}">${cuisineLabel(r)}</div>`;
}

const URGENCY_ORDER = { urgent: 0, soon: 1, week: 2, long: 3 };

// The kitchen items a recipe uses, most urgent first
function kitchenItemsFor(recipeId) {
  const seen = new Set();
  return currentIngredients(recipeId).map((i) => inventoryItem(i.invId)).filter(Boolean)
    .filter((it) => !seen.has(it.id) && seen.add(it.id))
    .sort((a, b) => (URGENCY_ORDER[a.urgency] ?? 2) - (URGENCY_ORDER[b.urgency] ?? 2));
}

// How long an ingredient has, in plain words, next to it on recipe cards ("use in 2-4 days")
function itemTimeline(it) {
  if (it.pantryItem) return "pantry";
  if (it.pastLife) return "check it's still good";
  const m = /(\d+)\s*to\s*(\d+)\s*days?/i.exec(it.freshness || "") || /(\d+)\s*days?/i.exec(it.freshness || "");
  if (!m) return it.urgency === "urgent" ? "use today" : it.urgency === "soon" ? "use in a few days" : "";
  const min = Number(m[1]), max = Number(m[2] || m[1]);
  if (max <= 1) return "use today";
  if (min >= 14) return "good for 2+ weeks";
  if (min >= 7) return "good for 1+ week";
  return min === max || !m[2] ? `use in ${max} days` : `use in ${min}-${max} days`;
}

// How many ingredients you'd need to buy (pantry staples are assumed on hand)
function toBuyCount(recipeId) {
  return currentIngredients(recipeId).filter((i) => !i.pantry && !i.leftOut && !i.swappedFrom && (i.markedMissing || !inventoryItem(i.invId))).length;
}

// Just the ingredients: each kitchen item with a colored dot and how long it has
// (red: use now, orange: in a few days, green: a week or more, grey: pantry), then what you'd need to buy.
function foodPoints(entry, max = 4) {
  const items = kitchenItemsFor(entry.recipeId);
  const toBuy = toBuyCount(entry.recipeId);
  const chip = (it) => {
    const level = it.pantryItem ? "pantry" : it.pastLife ? "urgent" : it.urgency || "week";
    const when = itemTimeline(it);
    return `<li class="fp ${level}" title="${escapeHtml(it.freshness || "")}"><span class="fp-dot"></span><span>${escapeHtml(it.name)}${when ? `<span class="fp-when">, ${escapeHtml(when)}</span>` : ""}</span></li>`;
  };
  const shown = items.slice(0, max).map(chip);
  if (items.length > max) shown.push(`<li class="fp more">+${items.length - max} more</li>`);
  if (toBuy) shown.push(`<li class="fp buy">${toBuy} to buy</li>`);
  return shown.length ? `<ul class="food-points" aria-label="Ingredients from your kitchen">${shown.join("")}</ul>` : "";
}

// Colored time and match badges: green fits / mostly have it, amber close, red over / mostly missing
/* Difficulty as 1-3 bars (Easy, Medium, Hard), centered like the other badge icons */
function levelIcon(difficulty) {
  const level = { Easy: 1, Medium: 2, Hard: 3 }[difficulty] || 2;
  const bars = ["M6 18v-4", "M12 18v-8", "M18 18v-12"].map((d, i) => `<path d="${d}"${i < level ? "" : ' opacity="0.3"'}/>`).join("");
  return `<svg class="ic sm" viewBox="0 0 24 24" aria-hidden="true" style="stroke-width:2.6">${bars}</svg>`;
}

function statBadges(r) {
  const tonight = minutesTonight();
  const t = !r.minutes ? "" : r.minutes <= tonight ? "good" : r.minutes <= tonight + 15 ? "mid" : "bad";
  const toBuy = toBuyCount(r.id);
  return `
    <span class="stat ${t}" title="${r.minutes <= tonight ? "Fits your cooking time" : "Longer than your cooking time"}">${icon("clock", "sm")}${r.minutes} min</span>
    ${toBuy ? "" : `<span class="stat good" title="Pantry staples like oil and salt are assumed on hand">${icon("check", "sm")}Have everything</span>`}
    <span class="stat plain">${levelIcon(r.difficulty)}${escapeHtml(r.difficulty || "")}</span>`;
}

// Spoilage first, then match. Order by:
//   1. how urgent the most urgent kitchen item is (use now > a few days > a week > longer),
//   2. then match %: of two recipes rescuing the same chicken, the one you can make wins,
//   3. then how many going-off items it uses.
const SPOIL_LEVEL = { urgent: 3, soon: 2, week: 1, long: 0 };
function spoilageLevel(recipeId) {
  return kitchenItemsFor(recipeId).reduce((m, it) => Math.max(m, it.pantryItem ? 0 : it.pastLife ? 3 : SPOIL_LEVEL[it.urgency] ?? 0), 0);
}
function goingOffCount(recipeId) {
  return kitchenItemsFor(recipeId).filter((it) => !it.pantryItem && (it.pastLife || it.urgency === "urgent" || it.urgency === "soon")).length;
}
// Default order ("Best for tonight"): rescue food going off first, then recipes you can make without a big
// shop (nothing to buy > 1-2 > 3 or more), then the predicted rating, then fewest to buy.
const buyBucket = (id) => Math.min(2, Math.ceil(toBuyCount(id) / 2));     // 0 | 1-2 | 3+
const rating = (id) => (recipeById(id) || {}).predictedRating ?? 3;
function sortBySpoilageThenMatch(list) {
  return [...list].sort((a, b) => spoilageLevel(b.recipeId) - spoilageLevel(a.recipeId)
    || buyBucket(a.recipeId) - buyBucket(b.recipeId)
    || rating(b.recipeId) - rating(a.recipeId)
    || toBuyCount(a.recipeId) - toBuyCount(b.recipeId)
    || goingOffCount(b.recipeId) - goingOffCount(a.recipeId));
}

/* Other ways to order the same recipes (ties fall back to the default order) */
const DIFFICULTY = { Easy: 1, Medium: 2, Hard: 3 };
const SORTS = {
  best: { label: "Best for tonight", desc: "Recipes that use up ingredients before they spoil, then the ones that need the least shopping", by: () => 0 },
  rating: { label: "Highest rated", desc: "Recipes we think you'll like most, based on your tastes and ratings", by: (a, b) => rating(b) - rating(a) },
  toBuy: { label: "Fewest to buy", desc: "Recipes you can make with what you already have", by: (a, b) => toBuyCount(a) - toBuyCount(b) },
  quick: { label: "Quickest", desc: "Shortest cooking time first", by: (a, b) => (recipeById(a).minutes || 999) - (recipeById(b).minutes || 999) },
  easy: { label: "Easiest", desc: "Simplest recipes first", by: (a, b) => (DIFFICULTY[recipeById(a).difficulty] || 2) - (DIFFICULTY[recipeById(b).difficulty] || 2) },
};
function sortedForShow(list) {
  const sort = SORTS[state.home.sort] || SORTS.best;
  const base = sortBySpoilageThenMatch(list);
  return base.map((e, i) => [e, i]).sort(([a, i], [b, j]) => sort.by(a.recipeId, b.recipeId) || i - j).map(([e]) => e);
}
function setSort(key) {
  state.home.sort = key;
  log("Recipe", `Sorted recipes by ${SORTS[key].label}`);
  render();
}

function recipeCard(entry) {
  const r = recipeById(entry.recipeId);
  if (!r) return "";
  const saved = state.saved.includes(r.id);
  const meta = [ratingLine(r), saved ? "In your cookbook" : ""].filter(Boolean).join(" · ");
  return `
    <div class="recipe-card ${state.home.highlight === r.id ? "updated" : ""}" onclick="openRecipe('${r.id}')">
      ${state.home.highlight === r.id ? `<span class="updated-tag">Updated for you</span>` : ""}
      ${recipeThumb(r, "recipe-img")}
      <div class="recipe-body">
        <div class="recipe-name">${escapeHtml(r.name)}</div>
        ${r.community && typeof communityBadge === "function" ? communityBadge(r) : ""}
        ${typeof recipeStatsLine === "function" ? recipeStatsLine(r) : ""}
        ${foodPoints(entry)}
        <div class="recipe-stats">${statBadges(r)}</div>
        ${meta ? `<div class="predicted">${meta}</div>` : ""}
      </div>
    </div>`;
}

/* ---- Step 3: Recipe review: ingredients with Missing / Swap, freshness check, feedback ---- */
screens.recipe = () => {
  const id = state.currentRecipe;
  const r = recipeById(id);
  const rv = state.review;
  const ings = currentIngredients(id);
  const onHand = ings.filter((i) => i.pantry || i.leftOut || (!i.markedMissing && inventoryItem(i.invId))).length;
  const listed = state.home.list.find((e) => e.recipeId === id);
  const isSaved = state.saved.includes(id);

  return `
    ${r.image ? `<div class="recipe-hero photo" style="background-image:url('${escapeHtml(r.image)}')" role="img" aria-label="${escapeHtml(r.name)}"></div>`
      : `<div class="recipe-hero">${cuisineLabel(r)}</div>`}
    <h2>${escapeHtml(r.name)}</h2>
    ${r.community && typeof communityBadge === "function" ? `<div class="community-line">${communityBadge(r, { long: true })}${r.community.mine ? `<button class="link" onclick="editMyRecipe('${id}')">Edit</button>` : ""}</div>` : ""}
    ${typeof recipeStatsLine === "function" ? recipeStatsLine(r, { long: true }) : ""}
    <div style="margin-top:-6px">${foodPoints(listed || { recipeId: id, reason: r.reason }, 8)}</div>
    <div class="facts">
      <div><b>${(adaptedFor(id) || r).minutes} min</b><span>About</span></div>
      <div><b>${escapeHtml((adaptedFor(id) || r).difficulty)}</b><span>${cookSteps(id).length} steps</span></div>
      <div><b>${toBuyCount(id) ? `${toBuyCount(id)} to buy` : "None"}</b><span>${toBuyCount(id) ? "Ingredients" : "To buy"}</span></div>
    </div>
    ${ratingLine(r, { long: true }) ? `<div class="predicted">${ratingLine(r, { long: true })}</div>` : ""}
    ${(r.tags || []).includes("Plan ahead") ? `<div class="notice">Needs some time ahead (marinating, chilling or rising). Check the steps before you start.</div>` : ""}
    ${rv.notice ? `<div class="notice">${rv.notice}</div>` : ""}
    ${freshnessCard(id)}

    <div class="list-head"><h3>Ingredients</h3><span class="muted small-text">${onHand} of ${ings.length} on hand</span>${unitsToggle()}</div>
    <div class="ing-list">${ings.map((ing) => ingredientRow(id, ing)).join("")}</div>
    <p class="muted small-text">Pantry staples are assumed on hand. Missing something? Tap Missing or Swap.</p>
    ${typeof shoppingButton === "function" ? shoppingButton(id) : ""}
    ${(r.allergens || []).length ? `<p class="muted small-text">Allergen tags (a guide, not a guarantee; always check labels): ${escapeHtml(r.allergens.join(", "))}.</p>` : ""}
    ${r.community && r.sourceUrl ? `<p class="muted small-text credit">Imported from <a href="${escapeHtml(r.sourceUrl)}" target="_blank" rel="noopener">${escapeHtml((() => { try { return new URL(r.sourceUrl).hostname; } catch { return "the original"; } })())}</a></p>` : ""}
    ${r.credit ? `<p class="muted small-text credit">Recipe from <a href="https://www.themealdb.com" target="_blank" rel="noopener">${escapeHtml(r.credit)}</a>${r.sourceUrl ? ` · <a href="${escapeHtml(r.sourceUrl)}" target="_blank" rel="noopener">original</a>` : ""}${r.videoUrl ? ` · <a href="${escapeHtml(r.videoUrl)}" target="_blank" rel="noopener">video</a>` : ""}</p>` : ""}

    <div class="btn-pair">
      <button class="btn primary" onclick="cookNow()">Start cooking</button>
      <button class="btn ghost" onclick="saveForLater()" ${isSaved ? "disabled" : ""}>${icon("book")}${isSaved ? "In cookbook" : "Save to cookbook"}</button>
    </div>

    <div class="feedback-box">
      <h4>Not quite right?</h4>
      <div class="chips">${SIM.feedbackPrompts.map((p, n) => chip(p, false, `giveFeedback(${n})`, "feedback")).join("")}</div>
      ${rv.pickDislike ? `
        <div class="dislike-pick">
          <p class="muted small-text">Which ingredient don't you like?</p>
          <div class="chips">${ings.filter((i) => !i.pantry).map((i) => chip(i.name, false, `dislikeIngredient('${i.key}')`)).join("")}</div>
        </div>` : ""}
    </div>`;
};

/* The freshness question for any item. The built-in demo items keep their written wording. */
function freshnessWording(invId) {
  const preset = SIM.freshnessCheck[invId];
  if (preset && !RECIPES[state.currentRecipe]) return preset;
  const item = state.inventory.find((i) => i.id === invId);
  const name = item ? item.name.toLowerCase() : "that ingredient";
  return {
    question: `Check your ${escapeHtml(name)}: still looking and smelling fresh?`,
    spoiledMessage: `Noted: ${name} went off. Removed from your list. Try a swap:`,
    suggestedSwap: null,
  };
}

function freshnessCard(recipeId) {
  const check = AI.freshnessCheckFor(recipeId);
  const spoiled = Object.keys(state.freshnessAnswers).filter((k) => state.freshnessAnswers[k] === "no");
  const itemName = (k) => (state.inventory.find((i) => i.id === k) || { name: "That ingredient" }).name;
  if (check && !state.freshnessAnswers[check.invId]) {
    return `
      <div class="question-card fresh-check" id="freshCheck">
        <div class="q-title">Freshness check</div>
        <p class="q-text">${check.question}</p>
        <p class="muted small-text">${escapeHtml(inventoryItem(check.invId).freshness)}.</p>
        <div class="row">
          <button class="btn ghost" onclick="answerFreshness('${check.invId}','yes')">Yes, it's fresh</button>
          <button class="btn ghost" onclick="answerFreshness('${check.invId}','no')">No</button>
        </div>
      </div>`;
  }
  const answeredHere = recipeById(recipeId).ingredients.map((i) => i.invId).filter((k) => state.freshnessAnswers[k]);
  return answeredHere.map((k) => state.freshnessAnswers[k] === "yes"
    ? `<div class="notice ok">${escapeHtml(itemName(k))}: you checked it looks and smells fresh.</div>`
    : spoiled.includes(k) ? `<div class="notice warn">${escapeHtml(freshnessWording(k).spoiledMessage.replace(" Try a swap:", ""))} Swap it below.</div>` : "").join("");
}

function ingredientRow(recipeId, ing) {
  const have = ing.pantry || (!ing.markedMissing && inventoryItem(ing.invId));
  let status;
  if (ing.leftOut) status = `<span class="ing-status out">Left out</span>`;
  else if (ing.pantry) status = `<span class="ing-status pantry">${ing.swappedFrom ? "Pantry (canned)" : "Pantry"}</span>`;
  else if (have) status = `<span class="ing-status have">Have it</span>`;
  else if (ing.swappedFrom && !ing.markedMissing) status = `<span class="ing-status buy">Not in your groceries</span>`;
  else if (ing.invId && state.freshnessAnswers[ing.invId] === "no") status = `<span class="ing-status missing">Spoiled</span>`;
  else status = `<span class="ing-status missing">${ing.optional ? "Missing · optional" : "Missing"}</span>`;

  const swapped = ing.swappedFrom ? `<div class="swapped-note">Swapped for ${escapeHtml(ing.swappedFrom)} · <button class="link" onclick="undoSwap('${ing.key}')">Undo</button></div>` : "";
  // A confirmed substitute the matching chose (lib/ingredients.js): "Use your red onion instead · same amount"
  const viaSub = have && ing.subWith && !ing.swappedFrom
    ? `<div class="swapped-note">Use ${ing.invId ? "your " : ""}${escapeHtml(String(ing.subWith).toLowerCase())} instead${ing.subNote ? ` · ${escapeHtml(ing.subNote)}` : ""}</div>` : "";
  const panel = state.review.swapFor === ing.key ? swapPanel(ing) : "";
  return `
    <div class="ing ${have ? "" : "is-missing"} ${state.review.swapFor === ing.key ? "open" : ""}">
      <div class="ing-row">
        <div class="ing-main">
          <div class="ing-name">${escapeHtml(niceName(ing.name))} <span class="qty">· ${escapeHtml(showQty(ing.qty))}</span></div>
          ${status}${swapped}${viaSub}
        </div>
        <div class="ing-actions">
          <button class="mini ${ing.markedMissing ? "on" : ""}" onclick="markMissing('${ing.key}')">Missing</button>
          <button class="mini" onclick="openSwap('${ing.key}')">${icon("swap", "sm")} Swap</button>
        </div>
      </div>
      ${panel}
    </div>`;
}

function swapPanel(ing) {
  const { allowed, hidden, loading, error } = AI.swapOptions(ing.key);
  const original = recipeById(state.currentRecipe).ingredients.find((i) => i.key === ing.key);
  const suggested = freshnessWording(original.invId).suggestedSwap;
  if (loading) {
    return `<div class="swap-panel"><div class="swap-title">${state.review.swapTitle}</div>
      <div class="loading-card small"><div class="spinner"></div><span>Finding swaps that fit this recipe...</span></div></div>`;
  }
  return `
    <div class="swap-panel">
      <div class="swap-title">${state.review.swapTitle}</div>
      ${error ? `<p class="muted small-text">${escapeHtml(error)}</p>` : ""}
      ${allowed.map((o, n) => {
        const inFridge = o.invId && inventoryItem(o.invId);
        const best = suggested && state.freshnessAnswers[original.invId] === "no" ? o.name === suggested : n === 0 && o.name !== "Leave it out";
        return `<button class="swap-option ${best ? "best" : ""}" onclick="chooseSwap('${ing.key}', ${n})">
          <span><b>${escapeHtml(o.name)}</b>${best ? ` <span class="best-tag">Suggested</span>` : ""}<small>${escapeHtml(o.note || "")}${inFridge && !/fridge/i.test(o.note || "") ? " · in your fridge" : ""}${o.confirmed ? " · confirmed swap" : ""}</small></span>
          <span class="use">Use</span></button>`;
      }).join("")}
      ${hidden.length ? `<p class="muted small-text">Not shown because of your allergies or dislikes: ${hidden.map((o) => `${o.name} (${(o.allergens || []).join(", ") || "dislike"})`).join(", ")}</p>` : ""}
      <button class="link" onclick="state.review.swapFor=null; render()">Close</button>
    </div>`;
}

/* ---- Step 5: Cook: one step per screen, swaps reflected, "Ingredient issue?" ---- */
screens.cook = () => {
  const c = state.cook;
  const r = recipeById(c.recipeId);
  const steps = cookSteps(c.recipeId);
  const total = steps.length;
  const last = c.step === total - 1;
  if (c.recalibrating) {
    return `
    <div class="cook-head"><div class="cook-title">${escapeHtml(r.name)}</div></div>
    <div class="loading-card"><div class="spinner"></div><span>${escapeHtml(c.recalibrating)}</span></div>`;
  }
  return `
    <div class="cook-head">
      <div class="cook-title">${escapeHtml(r.name)}</div>
      <div class="setup-progress"><span>Step ${c.step + 1} of ${total}</span>
        <div class="bar"><div style="width:${((c.step + 1) / total) * 100}%"></div></div></div>
    </div>
    ${c.notice ? `<div class="notice">${c.notice}</div>` : ""}
    <div class="step-card">
      <div class="step-num">${c.step + 1}</div>
      <p class="step-text">${stepText(c.recipeId, steps[c.step])}</p>
    </div>
    ${c.issueOpen ? issueSheet() : `<button class="btn issue block" onclick="openIssue()">${icon("alert", "sm")}Problem with an ingredient?</button>`}
    <div class="row cook-nav">
      <button class="btn ghost" onclick="${c.step === 0 ? "leaveCooking()" : "cookBack()"}">${c.step === 0 ? "Back to recipe" : "Back"}</button>
      <button class="btn primary" onclick="${last ? "cookDone()" : "cookNext()"}">${last ? "Done" : "Next step"}</button>
    </div>
    <details class="ing-summary"><summary>Ingredients for this recipe</summary>
      <ul>${currentIngredients(c.recipeId).filter((i) => !i.leftOut).map((i) => `<li>${escapeHtml(niceName(i.name))} · ${escapeHtml(showQty(i.qty))}${i.swappedFrom ? ` <span class="muted">(instead of ${escapeHtml(i.swappedFrom.toLowerCase())})</span>` : ""}</li>`).join("")}</ul>
    </details>`;
};

/* Is this ingredient used in this step? Templated steps name it as {key}; catalog steps by its words
   ("2 cloves garlic, minced" is in "Fry the garlic"). Plurals and the original name before a swap count too. */
function inStep(ing, template) {
  const text = String(template || "").toLowerCase();
  if (text.includes(`{${ing.key}}`)) return true;
  const stem = (w) => w.replace(/(es|s)$/, "");
  const words = text.split(/[^a-z]+/).filter(Boolean).map(stem);
  return [ing.name, ing.swappedFrom, ing.canonical].filter(Boolean).some((n) => {
    const parts = String(n).toLowerCase().split(/[^a-z]+/).filter((w) => w.length > 2).map(stem);
    const last = parts[parts.length - 1];       // "plain greek yogurt" → "yogurt"; "green chilli" → "chilli"
    return last && words.includes(last);
  });
}

/* Fill {placeholders} in a step with the current ingredient names; highlight anything changed */
function stepText(recipeId, template) {
  // A recalibrated recipe was rewritten for the swaps already: show it as written
  if (adaptedFor(recipeId)) return escapeHtml(typeof FFUnits !== "undefined" ? FFUnits.convertText(template, unitSystem()) : template);
  const ings = currentIngredients(recipeId);
  // Temperatures and amounts also in the person's measurements: "180C (350°F)"
  const html = escapeHtml(typeof FFUnits !== "undefined" ? FFUnits.convertText(template, unitSystem()) : template);
  // Catalog recipes have plain steps: show swaps by replacing the original ingredient's name in the text
  if (!/\{\w+\}/.test(template)) {
    const escRe = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    let out = html;
    for (const ing of ings.filter((i) => i.swappedFrom)) {
      const words = [...new Set([ing.swappedFrom, ing.canonical].filter(Boolean).map((w) => escapeHtml(w)))].sort((a, b) => b.length - a.length);
      if (!words.length) continue;
      const re = new RegExp(`\\b(${words.map(escRe).join("|")})\\b`, "gi");
      out = out.replace(re, (m) => (ing.leftOut ? m : `<mark>${escapeHtml(ing.name.toLowerCase())}</mark>`));   // left out: recalibrate() rewrites the steps before they show
    }
    return out;
  }
  return html.replace(/\{(\w+)\}/g, (match, key, offset) => {
    const ing = ings.find((i) => i.key === key);
    if (!ing) return match;
    const startOfSentence = offset === 0 || /[.!?]\s$/.test(html.slice(Math.max(0, offset - 2), offset));
    const cap = (t) => (startOfSentence ? t.charAt(0).toUpperCase() + t.slice(1) : t);
    const name = escapeHtml(ing.name.toLowerCase());
    if (ing.leftOut) return cap(escapeHtml((ing.swappedFrom || ing.name).toLowerCase()));   // recalibrate() rewrites the steps before they show
    return ing.swappedFrom ? `<mark>${cap(name)}</mark>` : cap(name);
  });
}

function issueSheet() {
  const c = state.cook;
  // Every ingredient still in the recipe, pantry staples included (they're only assumed on hand)
  const ings = currentIngredients(c.recipeId).filter((i) => !i.leftOut && (i.pantry || !i.invId || inventoryItem(i.invId) || i.key === c.issueKey));
  if (!c.issueKey) {
    // This step's ingredients first; "Something else" opens the whole list
    const here = ings.filter((i) => inStep(i, cookSteps(c.recipeId)[c.step]));
    const list = c.issueAll || !here.length ? ings : here;
    return `
      <div class="question-card issue-sheet">
        <div class="q-title">Which ingredient?</div>
        ${list === here ? `<p class="small-text muted">In this step:</p>` : ""}
        <div class="chips">${list.map((i) => chip(niceName(i.name), false, `pickIssueIngredient('${i.key}')`)).join("")}</div>
        ${list === here && here.length < ings.length ? `<button class="link" onclick="state.cook.issueAll = true; render()">Something else in the recipe</button>` : ""}
        <button class="link" onclick="closeIssue()">Cancel</button>
      </div>`;
  }
  const ing = ings.find((i) => i.key === c.issueKey);
  if (c.issueType) return issueSwapChoice(ing);
  return `
    <div class="question-card issue-sheet">
      <div class="q-title">What happened to the ${escapeHtml(ing.name.toLowerCase())}?</div>
      <div class="row">
        <button class="btn ghost" onclick="reportIssue('dontHave')">Don't have it</button>
        <button class="btn ghost" onclick="reportIssue('wentBad')">Went bad, threw it out</button>
      </div>
      <button class="link" onclick="closeIssue()">Cancel</button>
    </div>`;
}

/* ---- Step 6: Wrap up ---- */
screens.wrapUp = () => {
  const c = state.cook;
  const r = recipeById(c.recipeId);
  const w = SIM.wrapUp;
  const list = (names) => names.length > 1 ? names.slice(0, -1).join(", ") + " and " + names[names.length - 1] : names[0];
  const used = c.usedBeforeBad.length
    ? w.usedBeforeBad.replace("{items}", `<b>${escapeHtml(list(c.usedBeforeBad))}</b>`)
    : w.nothingUrgent;
  const swaps = currentIngredients(c.recipeId).filter((i) => i.swappedFrom);
  return `
    <div class="done-hero"><div class="done-check">${icon("check")}</div><h1>${w.title}</h1></div>
    <div class="used-card">${used}</div>
    ${c.wentBad.length ? `<div class="notice warn">${escapeHtml((c.lastIssueLeftOut ? w.spoiledNoteLeftOut : w.spoiledNote).replace("{items}", list(c.wentBad)))}</div>` : ""}
    ${(() => {
      const img = c.photoUrl || r.image;               // their own photo replaces the stock picture
      return `<div class="meal-photo ${img ? "photo" : ""}" ${img ? `style="background-image:url('${escapeHtml(img)}')"` : ""}>
      ${img ? "" : cuisineLabel(r)}
      ${c.photoUrl ? `<div class="photo-caption">${icon("camera", "sm")} Your photo. It stays on this device and isn't uploaded.</div>` : ""}
    </div>`;
    })()}
    <div class="meal-name">${escapeHtml(r.name)}${swaps.length ? `<small>With your changes: ${swaps.map((i) => i.leftOut ? `no ${escapeHtml(i.swappedFrom.toLowerCase())}` : `${escapeHtml(i.name.toLowerCase())} instead of ${escapeHtml(i.swappedFrom.toLowerCase())}`).join("; ")}</small>` : ""}</div>
    <div class="row">
      <label class="btn ${c.photoUrl ? "soft" : "ghost"}">${icon("camera")}${c.photoUrl ? "Change photo" : w.photoButton}
        <input type="file" accept="image/*" capture="environment" hidden onchange="addPhoto(this)"></label>
      <button class="btn ${c.saved ? "soft" : "primary"}" onclick="saveToCookbook()" ${c.saved ? "disabled" : ""}>${icon("book")}${c.saved ? "In cookbook" : w.cookbookButton}</button>
    </div>
    ${c.saved ? `<div class="notice ok">${w.cookbookSaved}</div>` : ""}
    <div class="feedback-box make-again">
      <h4>${w.makeAgainQuestion}</h4>
      <div class="chips">${chip("Yes", c.makeAgain === true, "setMakeAgain(true)")}${chip("No", c.makeAgain === false, "setMakeAgain(false)")}</div>
    </div>
    <div class="feedback-box">
      <h4>${w.processQuestion}</h4>
      <div class="chips">${w.processPrompts.map((p, n) => chip(p, c.process.includes(p), `toggleProcess(${n})`)).join("")}</div>
      <textarea id="processComment" placeholder="${escapeHtml(w.commentPlaceholder)}">${escapeHtml(c.comment)}</textarea>
    </div>
    <button class="btn primary block" onclick="finishWrapUp()">${w.finishButton}</button>`;
};

/* =========================== 6. ACTIONS =========================== */

/* Step 1: quiz */
function startSetup() {
  log("Setup", "Started setup (saw expectation copy: suggestions improve with cooking; inventory is an estimate)");
  go("quizPrefs");
}

function toggleMulti(field, value) {
  const list = state.prefs[field];
  const noneOption = { allergies: "No allergies", dislikes: "No dislikes" }[field];
  if (list.includes(value)) {
    state.prefs[field] = list.filter((v) => v !== value);
  } else if (value === noneOption) {
    state.prefs[field] = [value];                       // "None" clears the others
  } else {
    state.prefs[field] = list.filter((v) => v !== noneOption).concat(value);
  }
  if (field === "allergies" && state.prefs.allergies.length) state.quizError = false;
  render();
}

/* Write in a cuisine or allergy that isn't on the list. It's added as a chip and selected. */
/* Cuisines: the mockup's nine as icon tiles; "More cuisines" as small chips that become tiles
   when picked; anything typed in becomes a tile too. Selected tiles get the green border,
   tint and check, whichever way they were added. */
const CUISINE_ICONS = {
  Caribbean: '<path d="M4 16c5 1 11-3 14-9l2 1c-1 7-7 12-13 12-2 0-3-2-3-4Z"/><path d="M8 17c4-1 8-4 10-8"/>',
  "East & Southeast Asian": '<path d="M3 12h18a9 8 0 0 1-18 0Zm4 8h10m-6-8 6-8m-2 8 6-8"/>',
  Ethiopian: '<ellipse cx="12" cy="15" rx="9" ry="5"/><path d="M4 14 13 6l5 4-7 6H8m6-5h.01m-4 1h.01"/>',
  French: '<path d="M3 16c0-6 4-10 9-10s9 4 9 10l-3 2-3-3H9l-3 3-3-2Zm4-7 2 6m4-9 2 9m2-7 1 5"/>',
  Indian: '<path d="M5 12h14v2a7 6 0 0 1-14 0v-2Zm0 2H2m17 0h3M9 8c-2-2 2-2 0-4m6 4c-2-2 2-2 0-4"/>',
  Italian: '<path d="m4 20 5-16a17 17 0 0 1 11 11L4 20ZM8 8a13 13 0 0 1 8 8"/><circle cx="11" cy="13" r="1"/>',
  Mediterranean: '<path d="M4 20 20 4m-7 7c-2-5 0-7 5-7-1 4-2 6-5 7Zm-3 4c-4-1-6 0-5 3s4 0 5-3Zm3-2c4-2 6-1 7 2-4 2-6 1-7-2Z"/>',
  Mexican: '<path d="M3 18h18a9 9 0 0 0-18 0Zm2-6c1-4 4-4 5-4 2-3 5-2 6 0 2 0 4 1 4 4M9 14h.01m6 0h.01"/>',
  "Middle Eastern": '<path d="M8 20 20 8c1-2-4-6-6-5L4 14m12-2-4 4"/><ellipse cx="7" cy="17" rx="4" ry="3" transform="rotate(45 7 17)"/><path d="M6 16h.01M8 18h.01"/>',
};
const CUISINE_BOWL = '<path d="M3 12h18a9 8 0 0 1-18 0Zm5 8h8"/>';   // any other cuisine

function cuisinePicker() {
  const picked = state.prefs.cuisines || [];
  const main = SIM.quiz.cuisines;
  const more = SIM.quiz.moreCuisines || [];
  // Tiles: the nine, then anything else they've picked (from More or typed in), in the order picked
  const extraTiles = picked.filter((c) => !main.includes(c));
  const quote = (o) => o.replace(/\\/g, "\\\\").replace(/'/g, "\\'").replace(/"/g, "&quot;");
  const tile = (name) => {
    const on = picked.includes(name);
    return `<button type="button" class="ctile ${on ? "on" : ""}" aria-pressed="${on}" onclick="toggleMulti('cuisines', '${quote(name)}')">
      <svg viewBox="0 0 24 24" aria-hidden="true">${CUISINE_ICONS[name] || CUISINE_BOWL}</svg><span>${escapeHtml(name)}</span></button>`;
  };
  const moreLeft = more.filter((c) => !picked.includes(c));
  return `
    <div class="cuisine-grid">${[...main, ...extraTiles].map(tile).join("")}</div>
    ${moreLeft.length ? `<div class="more-cuisines"><span class="small-text muted">More cuisines</span>
      <div class="chips">${moreLeft.map((c) => `<button type="button" class="chip small" onclick="toggleMulti('cuisines', '${quote(c)}')">+ ${escapeHtml(c)}</button>`).join("")}</div></div>` : ""}
    <div class="write-in cuisine-add">
      <input id="writeIn-cuisines" placeholder="Add another cuisine" maxlength="64" onkeydown="if (event.key === 'Enter') addWriteIn('cuisines')">
      <button class="btn ghost small" onclick="addWriteIn('cuisines')">Add</button>
    </div>`;
}

function addWriteIn(field) {
  const input = document.getElementById(`writeIn-${field}`);
  const raw = (input ? input.value : "").trim().replace(/\s+/g, " ");
  if (!raw) return toast("Type it first, then tap Add.");
  const value = raw.charAt(0).toUpperCase() + raw.slice(1);
  const known = [...SIM.quiz[field], ...(field === "cuisines" ? SIM.quiz.moreCuisines || [] : []), ...(state.prefs.custom[field] || [])];
  const existing = known.find((o) => o.toLowerCase() === value.toLowerCase());
  const name = existing || value;
  if (!existing) state.prefs.custom[field] = [...(state.prefs.custom[field] || []), name];
  if (!state.prefs[field].includes(name)) toggleMulti(field, name);
  log("Setup", `Wrote in ${field === "allergies" ? "an allergy" : "a cuisine"}: ${name}`);
  render();
}

function pickSingle(field, value) {
  state.prefs[field] = state.prefs[field] === value ? null : value;
  render();
}

/* ---- Search-as-you-type picker for dislikes and allergies ----
   Shows what's been added as removable tags, and a dropdown of common options that narrows as
   you type. Anything typed can be added too. Many or none are both fine. The dropdown is updated
   in place (not a full render) so typing never loses focus. */
const TAG_SOURCES = { dislikes: () => FFFood.COMMON_DISLIKES, allergies: () => FFFood.COMMON_ALLERGIES };
const TAG_NONE = { dislikes: "No dislikes", allergies: "No allergies" };
const tagPick = { field: null, active: 0, options: [] };

/* Preset choices with icons (from the onboarding mockup); anything else is typed in */
const FOOD_PRESETS = {
  dislikes: [
    ["Mushrooms", '<path d="M3 13a9 9 0 0 1 18 0H3Zm7 0v5a2 2 0 0 0 4 0v-5"/>'],
    ["Olives", '<ellipse cx="10" cy="14" rx="4" ry="6" transform="rotate(35 10 14)"/><path d="M13 10c0-4 3-6 7-6-1 4-3 6-7 6Z"/>'],
    ["Cilantro", '<path d="M12 21v-7m0 1C5 16 3 12 5 9c1-1 2-1 3-1-1-2 1-5 4-5s5 3 4 5c1 0 2 0 3 1 2 3 0 7-7 6Zm0 0-3-4m3 4 3-4"/>'],
    ["Tofu", '<path d="m3 8 9-5 9 5v9l-9 5-9-5V8Zm0 0 9 5 9-5m-9 5v9"/>'],
    ["Very spicy food", '<path d="M17 7c4 1 3 6 0 9s-8 4-13 3c5-2 6-4 7-8 1-3 3-5 6-4Zm0 0c0-2 1-3 3-4"/>'],
    ["Onions", '<path d="M12 3v4m-3-4 3 4 3-4m-3 4c-2 3-7 5-7 9a7 5 0 0 0 14 0c0-4-5-6-7-9Zm0 0c-2 4-5 9-2 12m2-12c2 4 5 9 2 12"/>'],
  ],
  allergies: [
    ["Peanuts", '<path d="M8 6c3-4 9-1 8 3l-1 3c3 4 0 8-4 8-4 0-6-3-5-6l2-3c-1-2-1-4 0-5Zm1 4 5 1m-7 4 8 2M12 6l-1 3m0 6-1 3"/>'],
    ["Tree nuts", '<path d="M12 4c1 4 7 5 7 10a7 7 0 0 1-14 0c0-5 6-6 7-10Zm0 4c-3 4-4 7-2 10m3-8c2 3 2 5 1 7"/>'],
    ["Dairy", '<path d="M8 3h8v4l3 4v10H5V11l3-4V3Zm0 4h8M5 11h14M9 15h6"/>'],
    ["Eggs", '<path d="M12 3c3 0 7 6 7 11a7 7 0 0 1-14 0c0-5 4-11 7-11Z"/>'],
    ["Fish", '<path d="M3 12c4-5 9-6 13-1l5-4v10l-5-4c-4 5-9 4-13-1Zm5 0h.01"/>'],
    ["Shellfish", '<path d="M12 20c-4-3-9-6-9-11 0-2 2-3 4-3 1-3 4-3 5-1 1-2 4-2 5 1 2 0 4 1 4 3 0 5-5 8-9 11Zm0-1V8m-1 10L7 9m6 9 4-9"/>'],
  ],
};
const CHECK_SVG = '<svg class="fchip-check" viewBox="0 0 24 24" aria-hidden="true"><path d="m5 12 4 4 10-10"/></svg>';

/* Dislikes and allergies: what you've typed in sits above the box as green chips you can remove;
   the box suggests common foods as you type; the six presets toggle on and off with a check. */
function tagPicker(field, placeholder) {
  const chosen = state.prefs[field].filter((v) => v !== TAG_NONE[field]);
  const presets = FOOD_PRESETS[field] || [];
  const presetNames = presets.map(([n]) => n.toLowerCase());
  const custom = chosen.filter((v) => !presetNames.includes(v.toLowerCase()));
  const quote = (o) => o.replace(/\\/g, "\\\\").replace(/'/g, "\\'").replace(/"/g, "&quot;");
  return `
    <div class="tag-picker">
      ${custom.length ? `<div class="fchips custom">${custom.map((v) => `
        <button type="button" class="fchip on" aria-label="Remove ${escapeHtml(v)}" onclick="removeTag('${field}', '${quote(v)}')"><span>${escapeHtml(v)}</span><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18"/></svg></button>`).join("")}</div>` : ""}
      <div class="tag-search">
        <div class="tag-entry">
          <input id="tagInput-${field}" type="text" autocomplete="off" maxlength="64" role="combobox" aria-expanded="false" aria-controls="tagMenu-${field}"
            placeholder="${escapeHtml(placeholder)}" oninput="tagSuggest('${field}')" onfocus="tagSuggest('${field}')"
            onkeydown="tagKey(event, '${field}')" onblur="setTimeout(() => tagHide('${field}'), 150)">
          <button type="button" class="tag-add" onclick="addTyped('${field}')">Add</button>
        </div>
        <div class="tag-menu" id="tagMenu-${field}" role="listbox" hidden></div>
      </div>
      <div class="fchips">${presets.map(([name, svg]) => {
        const on = chosen.some((v) => v.toLowerCase() === name.toLowerCase());
        return `<button type="button" class="fchip ${on ? "on" : ""}" aria-pressed="${on}" onclick="${on ? "removeTag" : "addTag"}('${field}', '${quote(name)}')"><svg viewBox="0 0 24 24" aria-hidden="true">${svg}</svg><span>${escapeHtml(name)}</span>${CHECK_SVG}</button>`;
      }).join("")}</div>
    </div>`;
}

function addTyped(field) {
  const input = document.getElementById(`tagInput-${field}`);
  const text = (input ? input.value : "").trim();
  if (!text) return toast("Type a food first, then tap Add.");
  addTag(field, text, true);
}

function tagSuggest(field) {
  const input = document.getElementById(`tagInput-${field}`);
  const menu = document.getElementById(`tagMenu-${field}`);
  if (!input || !menu) return;
  document.querySelectorAll(".tag-menu").forEach((m) => { if (m !== menu) m.hidden = true; });   // one open at a time
  const typed = input.value.trim();
  const q = typed.toLowerCase();
  const chosen = state.prefs[field].map((v) => v.toLowerCase());
  const pool = TAG_SOURCES[field]().filter((o) => !chosen.includes(o.toLowerCase()));
  const starts = pool.filter((o) => o.toLowerCase().startsWith(q));
  const contains = pool.filter((o) => !o.toLowerCase().startsWith(q) && o.toLowerCase().includes(q));
  const options = q ? [...starts, ...contains].slice(0, 7) : pool.slice(0, 7);
  if (typed && !options.some((o) => o.toLowerCase() === q) && !chosen.includes(q)) options.push(`__add__${typed}`);
  Object.assign(tagPick, { field, active: 0, options });
  menu.innerHTML = options.map((o, i) => {
    const add = o.startsWith("__add__");
    const label = add ? `Add "${escapeHtml(o.slice(7))}"` : escapeHtml(o);
    return `<div class="tag-option ${i === 0 ? "active" : ""} ${add ? "add" : ""}" role="option" data-i="${i}"
      onmousedown="event.preventDefault(); tagChoose('${field}', ${i})">${label}</div>`;
  }).join("");
  menu.hidden = !options.length;
  input.setAttribute("aria-expanded", String(!!options.length));
}

function tagHide(field) {
  const menu = document.getElementById(`tagMenu-${field}`);
  if (menu) menu.hidden = true;
}

function tagKey(event, field) {
  const menu = document.getElementById(`tagMenu-${field}`);
  const n = tagPick.field === field ? tagPick.options.length : 0;
  if (event.key === "ArrowDown" || event.key === "ArrowUp") {
    event.preventDefault();
    if (!n) return tagSuggest(field);
    tagPick.active = (tagPick.active + (event.key === "ArrowDown" ? 1 : n - 1)) % n;
    menu.querySelectorAll(".tag-option").forEach((el, i) => el.classList.toggle("active", i === tagPick.active));
  } else if (event.key === "Enter") {
    event.preventDefault();
    const typed = event.target.value.trim();
    if (n) tagChoose(field, tagPick.active);
    else if (typed) addTag(field, typed, true);
  } else if (event.key === "Escape") {
    tagHide(field);
  } else if (event.key === "Backspace" && !event.target.value) {
    const chosen = state.prefs[field].filter((v) => v !== TAG_NONE[field]);
    if (chosen.length) removeTag(field, chosen[chosen.length - 1], true);
  }
}

function tagChoose(field, i) {
  const o = tagPick.options[i];
  if (o) addTag(field, o.startsWith("__add__") ? o.slice(7) : o, true);
}

/* fromInput: the person was typing in the search box (a dropdown pick, Enter, Add). Only then does
   the cursor go back to the box with the dropdown open; tapping a preset button leaves both closed. */
function addTag(field, raw, fromInput = false) {
  const text = String(raw || "").trim().replace(/\s+/g, " ");
  if (!text) return;
  const known = TAG_SOURCES[field]().find((o) => o.toLowerCase() === text.toLowerCase());
  const value = known || text.charAt(0).toUpperCase() + text.slice(1);
  const list = state.prefs[field].filter((v) => v !== TAG_NONE[field]);
  if (!list.some((v) => v.toLowerCase() === value.toLowerCase())) list.push(value);
  state.prefs[field] = list;
  log("Setup", `Added ${field === "allergies" ? "an allergy" : "a dislike"}: ${value}`);
  render();
  const input = fromInput && document.getElementById(`tagInput-${field}`);
  if (input) { input.focus(); tagSuggest(field); }
}

function removeTag(field, value, fromInput = false) {
  state.prefs[field] = state.prefs[field].filter((v) => v !== value && v !== TAG_NONE[field]);
  render();
  const input = fromInput && document.getElementById(`tagInput-${field}`);
  if (input) input.focus();
}

// Dietary needs: vegan includes vegetarian, so picking one doesn't need the other
function toggleDiet(d) {
  const list = state.prefs.diets || [];
  state.prefs.diets = list.includes(d) ? list.filter((x) => x !== d) : [...list, d];
  log("Setup", `Dietary needs: ${state.prefs.diets.join(", ") || "none"}`);
  render();
}

function finishPrefs() {
  const p = state.prefs;
  // Allergies and dislikes are optional: none means none
  p.allergies = p.allergies.filter((v) => v !== TAG_NONE.allergies);
  p.dislikes = p.dislikes.filter((v) => v !== TAG_NONE.dislikes);
  state.quizError = false;
  const show = (v) => (Array.isArray(v) ? (v.length ? v.join(", ") : "none chosen") : v || "not answered");
  log("Setup", `Quiz answers: cuisines: ${show(p.cuisines)}; dislikes: ${show(p.dislikes)}; skill: ${show(p.skill)}; weeknight time: ${show(p.time)}; budget: ${show(p.budget)}`);
  log("Setup", p.allergies.length ? `Allergies saved: ${p.allergies.join(", ")} (recipes, swaps, and substitutions will exclude these)` : "No allergies added");
  go("quizTaste");
}

function answerTaste(id, answer) {
  state.tasteAnswers[id] = answer;
  const r = tasteDishes().find((x) => x.id === id) || { name: id, cuisine: "" };
  log("Setup", `Example recipe "${r.name}" (${r.cuisine}): ${answer === "yes" ? "Yes" : "No"}`);
  render();
}

function finishTaste() {
  const yes = tasteDishes().filter((r) => state.tasteAnswers[r.id] === "yes").map((r) => r.name);
  const no = tasteDishes().filter((r) => state.tasteAnswers[r.id] === "no").map((r) => r.name);
  log("Setup", `Taste check done: ${yes.length} Yes, ${no.length} No, ${tasteDishes().length - yes.length - no.length} skipped`);
  if (state.setupDone) return backHomeFresh("Updated tastes and allergies");   // editing later: straight back with new picks
  go("addGroceries");
}

/* After changing groceries or tastes later on: fresh picks for tonight, back on home */
function backHomeFresh(why) {
  state.tonight = null;
  Object.assign(state.home, { query: "", chip: null });
  showTonight(why);
  go("home");
}

/* Step 1: groceries */
/* Receipt photos, fridge or pantry photos and Gmail receipts live in scan.js */

function scanReceipt() {
  state.receiptStage = "scanning";
  log("Setup", "Added sample receipt photo (Trader Joe's, Monday)");
  render();
  setTimeout(() => {
    state.receiptStage = "scanned";
    const r = AI.readReceipt();
    const perishables = r.lines.filter((l) => l.kind === "perishable").length;
    const pantry = r.lines.filter((l) => l.kind === "pantry").map((l) => l.raw);
    log("AI", `Read receipt: ${perishables} perishables found, 1 unclear line ("${SIM.unclearQuestion.raw}"), pantry staples skipped (${pantry.join(", ")})`);
    log("AI", `Asked: ${SIM.unclearQuestion.question}`);
    render();
  }, 1300);
}

function answerUnclear(answer) {
  const uq = SIM.unclearQuestion;
  state.unclearAnswer = answer;
  const fromPhoto = state.inventory.filter((i) => i.source);   // keep anything a photo, receipt, email or the user already added
  state.inventory = AI.findPerishables();
  fromPhoto.forEach((p) => { if (!state.inventory.some((i) => i.id === p.id)) state.inventory.push(p); });
  const spinach = state.inventory.find((i) => i.id === "spinach");

  if (answer === "yes") {
    spinach.status = "confirmed";
    log("Inventory", `Receipt line "${uq.raw}": confirmed as ${uq.guess}`);
  } else if (answer === "no") {
    log("Inventory", `Receipt line "${uq.raw}": answered No (not ${uq.guess})`);
  } else if (answer.startsWith("Not food")) {
    state.inventory = state.inventory.filter((i) => i.id !== "spinach");
    log("Inventory", `Receipt line "${uq.raw}": not a perishable, left out`);
  } else {
    spinach.name = answer;
    spinach.id = answer.toLowerCase().replace(/[^a-z]+/g, "-");   // no longer counts as spinach in recipes
    spinach.status = "corrected";
    log("Inventory", `Receipt line "${uq.raw}": corrected to ${answer}`);
  }
  render();
}

function confirmItem(id) {
  const item = state.inventory.find((i) => i.id === id);
  if (item.status === "confirmed") return;
  item.status = "confirmed";
  log("Inventory", `Confirmed ${item.name} (${item.qty})`);
  render();
}

function saveCorrection(id) {
  const item = state.inventory.find((i) => i.id === id);
  const newName = document.getElementById("editName").value.trim() || item.name;
  const newQty = document.getElementById("editQty").value.trim() || item.qty;
  log("Inventory", `Corrected ${item.name} (${item.qty}) → ${newName} (${newQty})`);
  item.name = newName;
  item.qty = newQty;
  item.status = "corrected";
  const frozenBox = document.getElementById("editFrozen");
  const dateBox = document.getElementById("editUseBy");
  if (frozenBox && !item.pantryItem) {
    if (frozenBox.checked && !item.frozen) {
      Object.assign(item, { frozen: true, frozenOn: localDate(), everFrozen: true });   // everFrozen keeps it out of the shelf-life learning
      log("Inventory", `${item.name}: marked as frozen (keeps about 3 months)`);
    } else if (!frozenBox.checked && item.frozen) {
      Object.assign(item, { frozen: false, frozenOn: null });
      applyUseBy(item, addDaysTo(localDate(), 3));                                      // thawed food: a cautious 3 days
      log("Inventory", `${item.name}: thawed, use by ${item.useBy}`);
    } else if (!frozenBox.checked && dateBox && dateBox.value && dateBox.value !== useByDate(item)) {
      applyUseBy(item, dateBox.value);
      log("Inventory", `${item.name}: use-by date set to ${dateBox.value} by the person`);
    }
    refreshFreshness(item);
  }
  state.editingItem = null;
  render();
}

function removeItem(id) {
  const item = state.inventory.find((i) => i.id === id);
  state.inventory = state.inventory.filter((i) => i.id !== id);
  log("Inventory", `Removed ${item.name} from inventory`);
  render();
}

function savePerishables() {
  state.setupDone = true;
  state.tonight = null;                        // the list changed: pick tonight's recipes again
  // Saving the list keeps what wasn't removed, but only items tapped ✓ (or corrected) say "Confirmed by you"
  state.inventory.forEach((i) => { if (i.status === "detected") i.status = "kept"; });
  log("Setup", `Setup complete. Saved preferences and ${state.inventory.length} perishables: ${state.inventory.map((i) => `${i.name} (${i.freshness})`).join("; ")}`);
  showTonight("Home opened");
  go("home");
}

/* Step 2: home */
function showTonight(why) {
  if (!state.tonight && BACKEND.available) { loadRealTonight(why); return; }
  if (!state.tonight) state.tonight = AI.tonight();          // plain-file demo only
  showRecipes(state.tonight, { mode: "tonight", title: `Best ${mealMoment().label}`, subtitle: tonightLabel(), why });
  if (BACKEND.available && state.tonight.some((e) => usesUnavailable(e.recipeId))) replaceUnavailable();
}

/* A recipe on tonight's list was counting on food that has since gone off or gone missing:
   swap just that card for the next best match (no AI call), keeping the rest of tonight's picks. */
async function replaceUnavailable() {
  for (const e of state.tonight.filter((x) => usesUnavailable(x.recipeId))) {
    const old = recipeById(e.recipeId);
    let next = null;
    try { next = (await recipeRequest("/api/recipes/next", {}, onScreenIds())).results[0] || null; } catch {}
    replaceInLists(e.recipeId, next);
    log("AI", `Replaced "${old.name}" on tonight's list: it needed food you no longer have${next ? `. New pick: "${recipeById(next.recipeId).name}"` : ""}`);
  }
  if (state.screen === "home" && state.home.mode === "tonight") render();
}

function tonightLabel() {
  if (!BACKEND.available) return "Demo recipes";
  // Says how the list is ordered (see sortBySpoilageThenMatch), whether the AI or the code picked them
  return SORTS.best.desc;
}

/* ---- Recipes from the server's catalog. Every request sends the same picture of the person. ---- */
function rankContext(extraExclude = []) {
  const p = state.prefs;
  return {
    inventory: state.inventory.filter((i) => inventoryItem(i.id))
      .map((i) => ({ id: i.id, name: i.name, canonical: i.canonical || null, urgency: i.urgency, highRisk: !!i.highRisk })),
    prefs: { cuisines: p.cuisines, dislikes: p.dislikes, allergies: p.allergies, diets: p.diets || [], skill: p.skill, time: p.time },
    tasteAnswers: tasteDishes().filter((r) => state.tasteAnswers[r.id])
      .map((r) => ({ dish: r.name, cuisine: r.cuisine, answer: state.tasteAnswers[r.id] })),
    minutesTonight: minutesTonight(),
    meal: mealMoment().key,                  // breakfast, lunch, afternoon, dinner or late: picks suit the time of day
    exclude: [...new Set([...state.saved, ...state.rejected, ...(state.recentlyCooked || []).slice(0, 3), ...extraExclude])],
    liked: state.liked || {},
    disliked: state.disliked || {},
    learned: state.learned || {},
  };
}

async function recipeRequest(path, extra = {}, extraExclude = []) {
  const res = await apiFetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...rankContext(extraExclude), ...extra }) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || `HTTP ${res.status}`), { status: res.status, data });
  rememberRecipes(data.recipes);
  return data;
}

/* Recipes the app needs by id (saved recipes after a reload) */
async function loadRecipesById(ids) {
  const missing = [...new Set(ids)].filter((id) => !RECIPES[id]);
  if (!missing.length || !BACKEND.available) return;
  try { await recipeRequest("/api/recipes/get", { ids: missing }); } catch {}
}

const onScreenIds = () => state.home.list.concat(state.tonight || []).map((e) => e.recipeId);

/* Tonight: with the real AI on, the server shortlists from the catalog and the AI picks 3 with reasons.
   Its picks are checked on the server (shortlisted, allowed, no repeats) and again here (allergies).
   Without the AI, or if it fails, the server's top 3 matches come back with code-written reasons. */
async function realTonight() {
  const real = BACKEND.mode === "real";
  const p = state.prefs;
  const data = await recipeRequest(real ? "/api/tonight" : "/api/recipes/shortlist", real ? {
    tonight: { day: todayName(), meal: mealMoment().key, minutesAvailable: minutesTonight() },
    preferences: { cuisines: p.cuisines, dislikes: p.dislikes, allergies: p.allergies, diets: p.diets || [], skill: p.skill, weeknightTime: p.time, budget: p.budget },
    perishables: state.inventory.filter((i) => inventoryItem(i.id) && !i.pantryItem).map((i) => ({ name: i.name, amount: i.qty, freshness: i.freshness, urgency: i.urgency })),
    recentRatings: state.recentRatings || [],
  } : {});
  const picks = (data.results || []).filter((e) => recipeById(e.recipeId) && AI.isAllowed(recipeById(e.recipeId)));
  if ((data.guardrailRemoved || []).length) log("AI", `Guardrail removed ${data.guardrailRemoved.length} AI pick(s) that weren't on the allowed shortlist: ${data.guardrailRemoved.join(", ")}`);
  if (data.aiError) {
    log("AI", `Real AI failed (${data.aiError}). Showing the top matches from your groceries instead.`);
    toast("The AI didn't answer, so these are your top matches.");
  }
  return { picks, model: data.model || null, recId: data.recId || null };
}

async function loadRealTonight(why) {
  const ticket = (state.tonightTicket = (state.tonightTicket || 0) + 1);
  Object.assign(state.home, { list: [], mode: "tonight", title: `Best ${mealMoment().label}`, subtitle: "", loading: true, error: null, highlight: null });
  if (state.screen === "home") render();
  let picks = [];
  try {
    const answer = await realTonight();
    picks = answer.picks;
    state.tonightSource = answer.model;
    state.home.recId = answer.recId;
  } catch (error) {
    if (ticket !== state.tonightTicket) return;
    log("AI", `Couldn't load recipes (${error.message})`);
    state.home.error = error.data && error.data.limitReached ? error.message : "Couldn't load recipes. Check your connection and try again.";
    state.tonightSource = null;
  }
  if (ticket !== state.tonightTicket) return;   // a newer request replaced this one
  state.tonight = picks.length ? picks : null;
  state.home.loading = false;
  showRecipes(picks, { mode: "tonight", title: `Best ${mealMoment().label}`, subtitle: tonightLabel(), why });
  if (state.screen === "home") render({ scrollTop: true });
}

function backToTonight() {
  state.home.query = "";
  state.home.chip = null;
  log("Recipe", "Cleared search and filters");
  showTonight("Back to tonight");
  render({ scrollTop: true });
}

function runSearch() {
  state.home.query = document.getElementById("searchBox").value;
  applySearch(state.home.query.trim() ? `Searched "${state.home.query.trim()}"` : null);
}

function tapFilterChip(name) {
  state.home.chip = state.home.chip === name ? null : name;
  state.home.query = document.getElementById("searchBox").value;
  applySearch(`${state.home.chip ? "Tapped" : "Turned off"} filter chip "${name}"`);
}

async function applySearch(action) {
  const h = state.home;
  if (action) log("Recipe", action);
  if (!h.query.trim() && !h.chip) {
    showTonight("Search cleared");
  } else {
    const label = [h.query.trim() && `"${h.query.trim()}"`, h.chip].filter(Boolean).join(" + ");
    let results;
    if (BACKEND.available) {
      const ticket = (state.searchTicket = (state.searchTicket || 0) + 1);
      Object.assign(h, { loading: true, error: null, mode: "search", title: `Searching ${label}...`, subtitle: "" });
      render({ scrollTop: true });
      try {
        const data = await recipeRequest("/api/recipes/search", { query: h.query, chip: h.chip });
        results = data.results || [];
        h.hidden = data.hidden || [];
      } catch (error) {
        results = [];
        h.hidden = [];
        h.error = "Couldn't search right now. Check your connection and try again.";
      }
      if (ticket !== state.searchTicket) return;
      h.loading = false;
    } else {
      results = AI.search(h.query, h.chip);
    }
    showRecipes(results, {
      mode: "search",
      title: `${results.length} recipe${results.length === 1 ? "" : "s"} for ${label}`,
      subtitle: results.length < 3
        ? `Only ${results.length} recipe${results.length === 1 ? "" : "s"} match without your allergens. Try another search or chip.`
        : "Still ranked by what you have and what's expiring soon",
      why: `Search/filter (${label})`,
    });
  }
  render({ scrollTop: true });
}

// Search matches that the person's allergies, diet or dislikes keep out of the results, and why.
// Their own recipes can be opened anyway (they added it); anyone else's can't.
function hiddenMatchesNote(h) {
  if (h.mode !== "search" || !(h.hidden || []).length) return "";
  return `<div class="notice warn small-text">${h.hidden.map((x) => `Not shown: <b>${escapeHtml(x.name)}</b> ${escapeHtml(x.why)}.${x.mine
    ? ` <button class="link" onclick="openHiddenRecipe('${x.id}')">Open your recipe anyway</button>` : ""}`).join("<br>")}</div>`;
}

// Hidden matches aren't loaded with the results: fetch the recipe by id, then open it
async function openHiddenRecipe(id) {
  await loadRecipesById([id]);
  if (recipeById(id)) openRecipe(id);
  else toast("Couldn't open that recipe. Try again in a moment.");
}

function openRecipe(id) {
  const r = recipeById(id);
  state.currentRecipe = id;
  if (state.screen !== "recipe") state.recipeFrom = ["saved", "shopping", "perishables"].includes(state.screen) ? state.screen : "home";
  state.review = { swapFor: null, swapTitle: "", pickDislike: false, notice: "" };
  log("Recipe", `Opened "${r.name}" (${matchPercent(id)}% match, ${r.minutes} min, predicted ${r.predictedRating})`);
  const check = AI.freshnessCheckFor(id);
  if (check && !state.freshnessAnswers[check.invId]) log("AI", `Asked freshness check: ${check.question}`);
  go("recipe");
}

/* Step 3: recipe review */
function recipeMods(recipeId = state.currentRecipe) {
  return (state.recipeMods[recipeId] = state.recipeMods[recipeId] || {});
}

function ingredientByKey(key) {
  return recipeById(state.currentRecipe).ingredients.find((i) => i.key === key);
}

function markMissing(key) {
  const ing = ingredientByKey(key);
  const mods = recipeMods();
  if (mods[key] && mods[key].status === "missing") {          // tap again to undo
    delete mods[key];
    const item = state.inventory.find((i) => i.id === ing.invId);
    if (item && item.status === "missing") item.status = "confirmed";
    log("Inventory", `Undid Missing for ${ing.name}`);
    state.review.swapFor = null;
    render();
    return;
  }
  const before = matchPercent(state.currentRecipe);
  mods[key] = { status: "missing" };
  const item = state.inventory.find((i) => i.id === ing.invId);
  if (item) item.status = "missing";
  log("Inventory", `Marked ${ing.name} as Missing in "${recipeById(state.currentRecipe).name}" (removed from inventory; match ${before}% → ${matchPercent(state.currentRecipe)}%)`);
  const { allowed } = AI.swapOptions(key);
  log("AI", `Suggested swaps for ${ing.name}: ${allowed.map((o) => o.name).join(", ")}`);
  state.review.swapFor = key;
  state.review.swapTitle = `No ${ing.name.toLowerCase()}? Try one of these:`;
  render();
}

function openSwap(key) {
  const ing = ingredientByKey(key);
  if (state.review.swapFor === key) { state.review.swapFor = null; render(); return; }
  state.review.swapFor = key;
  state.review.swapTitle = `Swap ${ing.name.toLowerCase()} for:`;
  log("Recipe", `Opened Swap options for ${ing.name}`);
  render();
}

/* Ask the server (and its AI) for swaps for one ingredient, once per recipe and ingredient */
async function loadSwaps(recipeId, ingKey) {
  state.swapCache = state.swapCache || {};
  const cacheKey = `${recipeId}|${ingKey}`;
  state.swapCache[cacheKey] = { allowed: [], hidden: [], loading: true };
  const r = recipeById(recipeId);
  const ing = r.ingredients.find((i) => i.key === ingKey);
  const leaveOut = { name: "Leave it out", note: "Skip it", invId: null, allergens: [] };
  try {
    const res = await apiFetch("/api/swaps", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        recipeName: r.name,
        ingredient: { name: ing.name, qty: ing.qty },
        otherIngredients: r.ingredients.filter((i) => i.key !== ingKey).map((i) => i.name),
        inventory: state.inventory.filter((i) => inventoryItem(i.id)).map((i) => ({ id: i.id, name: i.name })),
        prefs: { allergies: state.prefs.allergies, dislikes: state.prefs.dislikes },
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.limitReached ? data.error : "Couldn't get swap ideas right now.");
    state.swapCache[cacheKey] = { allowed: data.options || [leaveOut], hidden: data.hidden || [] };
    log("AI", `Suggested swaps for ${ing.name}: ${(data.options || []).map((o) => o.name).join(", ")}${(data.hidden || []).length ? ` (hidden for allergies/dislikes: ${data.hidden.map((o) => o.name).join(", ")})` : ""}`);
  } catch (error) {
    state.swapCache[cacheKey] = { allowed: [leaveOut], hidden: [], error: error.message };
  }
  if ((state.screen === "recipe" && state.currentRecipe === recipeId) || (state.screen === "cook" && state.cook && state.cook.recipeId === recipeId)) render();
}

function chooseSwap(key, index) {
  const ing = ingredientByKey(key);
  const option = AI.swapOptions(key).allowed[index] || { name: "Leave it out", invId: null, allergens: [] };
  const before = matchPercent(state.currentRecipe);
  const sub = { ...option, leftOut: option.name === "Leave it out" };
  recipeMods()[key] = { status: "swapped", sub };
  state.review.swapFor = null;
  state.review.notice = sub.leftOut
    ? `Recipe updated: leaving out the ${ing.name.toLowerCase()}. Steps will reflect this.`
    : `Recipe updated to use ${sub.name.toLowerCase()} instead of ${ing.name.toLowerCase()}. Steps will reflect this.`;
  log("Recipe", `Swapped ${ing.name} → ${sub.name} in "${recipeById(state.currentRecipe).name}" (grocery match ${before}% → ${matchPercent(state.currentRecipe)}%)`);
  render();
}

function undoSwap(key) {
  const ing = ingredientByKey(key);
  delete recipeMods()[key];
  state.review.notice = "";
  log("Recipe", `Undid swap for ${ing.name}`);
  render();
}

function answerFreshness(invId, answer) {
  const item = state.inventory.find((i) => i.id === invId);
  state.freshnessAnswers[invId] = answer;
  if (answer === "yes") {
    log("Feedback", `Freshness check: ${item.name} looks and smells fresh (Yes)`);
  } else {
    const wording = freshnessWording(invId);   // before the item is marked spoiled
    item.status = "spoiled";
    item.stock = "spoiled";                    // saved as spoiled: a real outcome for the freshness estimates
    log("Feedback", `Freshness check: ${item.name} is NOT fresh (No). Marked as spoiled in inventory (spoilage data recorded)`);
    const key = recipeById(state.currentRecipe).ingredients.find((i) => i.invId === invId).key;
    if (wording.suggestedSwap) log("AI", `Suggested swap for ${item.name}: ${wording.suggestedSwap}`);
    state.review.swapFor = key;
    state.review.swapTitle = wording.spoiledMessage;
  }
  render();
}

function cookNow() {
  const check = AI.freshnessCheckFor(state.currentRecipe);
  if (check && !state.freshnessAnswers[check.invId]) {
    toast("Please answer the quick freshness check first.");
    document.getElementById("freshCheck").scrollIntoView({ behavior: "smooth", block: "center" });
    return;
  }
  const r = recipeById(state.currentRecipe);
  const changes = currentIngredients(r.id).filter((i) => i.swappedFrom || i.markedMissing)
    .map((i) => (i.swappedFrom ? `${i.swappedFrom} → ${i.name}` : `${i.name} missing`));
  log("Recipe", `Tapped Cook now: "${r.name}" (${matchPercent(r.id)}% match${changes.length ? "; changes: " + changes.join(", ") : ""})`);
  startCooking();
}

/* Put a replacement where a recipe was, in tonight's list and the list on screen.
   Returns false if the recipe wasn't in either list. */
function replaceInLists(id, replacement) {
  let found = false;
  [...new Set([state.tonight, state.home.list])].forEach((list) => {
    const i = list ? list.findIndex((e) => e.recipeId === id) : -1;
    if (i >= 0) {
      found = true;
      if (replacement) list.splice(i, 1, replacement); else list.splice(i, 1);
    }
  });
  return found;
}

/* Save for later → moves to the saved list and a new recipe takes its place */
async function saveForLater() {
  const id = state.currentRecipe;
  const r = recipeById(id);
  state.saved.push(id);
  const shown = onScreenIds().includes(id);
  let replacement = null;
  if (shown && BACKEND.available) {
    try { replacement = (await recipeRequest("/api/recipes/next", {}, onScreenIds())).results[0] || null; } catch {}
  } else if (shown) {
    replacement = AI.nextRecipe();
  }
  replaceInLists(id, replacement);
  state.home.highlight = replacement && replacement.recipeId;
  log("Recipe", `Saved "${r.name}" for later (moved to Saved list)`);
  if (replacement) {
    log("AI", `Replaced it on home with "${recipeById(replacement.recipeId).name}" (${matchPercent(replacement.recipeId)}% match; reason: "${replacement.reason}")`);
  }
  go("home");
  toast(`Added "${r.name}" to your cookbook.${replacement ? " Here's a new suggestion in its place." : ""}`);
}

/* Feedback prompts: Too hard, Too long, Don't like an ingredient, Not in the mood, Show similar */
async function giveFeedback(n) {
  const prompt = SIM.feedbackPrompts[n];
  const id = state.currentRecipe;
  const r = recipeById(id);
  if (prompt === "Don't like an ingredient") {
    state.review.pickDislike = !state.review.pickDislike;
    render();
    return;
  }
  if (prompt === "Show similar") {
    let list = [];
    if (BACKEND.available) {
      try { list = (await recipeRequest("/api/recipes/similar", { recipeId: id })).results || []; }
      catch { toast("Couldn't load similar recipes. Try again."); return; }
    } else {
      list = AI.similarTo(id);
    }
    log("Feedback", `"Show similar" on "${r.name}"`);
    showRecipes(list, { mode: "similar", title: `Similar to ${r.name}`, subtitle: "Still ranked by what you have and what's expiring soon", why: "Show similar" });
    state.home.highlight = null;
    go("home");
    return;
  }
  replaceAfterFeedback(prompt, id, null, `"${prompt}" on "${r.name}"`);
}

function dislikeIngredient(key) {
  const ing = ingredientByKey(key);
  replaceAfterFeedback("Don't like an ingredient", state.currentRecipe, key, `"Don't like an ingredient" (${ing.name}) on "${recipeById(state.currentRecipe).name}"`);
}

async function replaceAfterFeedback(prompt, id, ingKey, description) {
  log("Feedback", description);
  state.rejected.push(id);
  state.rejectedReasons = { ...(state.rejectedReasons || {}), [id]: ingKey ? `${prompt}: ${(ingredientByKey(ingKey) || {}).name || ingKey}` : prompt };
  state.saved = state.saved.filter((x) => x !== id);       // feedback on a saved recipe takes it off the saved list
  let replacement = null;
  if (BACKEND.available) {
    try {
      replacement = (await recipeRequest("/api/recipes/replacement", { recipeId: id, prompt, ingKey }, onScreenIds())).results[0] || null;
    } catch {
      toast("Couldn't find a replacement right now.");
    }
  } else {
    replacement = AI.replacementFor(prompt, id, ingKey);
  }
  let message;
  if (replacement) {
    if (!replaceInLists(id, replacement)) {                  // opened from Saved: new pick goes on top, list keeps its size
      state.home.list.unshift(replacement);
      if (state.home.list.length > (state.home.mode === "tonight" ? 3 : 5)) state.home.list.pop();
    }
    state.home.highlight = replacement.recipeId;
    const n = recipeById(replacement.recipeId);
    log("AI", `Replaced "${recipeById(id).name}" with "${n.name}" (${n.stepCount} steps, ${n.minutes} min; reason: "${replacement.reason}")`);
    message = `Got it. We swapped in ${n.name}.`;
  } else {
    replaceInLists(id, null);
    log("AI", `No replacement found for "${recipeById(id).name}"; removed it`);
    message = "Got it. We removed that recipe.";
  }
  go("home");
  toast(message);
}

/* Step 5: cook */
function startCooking() {
  const id = state.currentRecipe;
  state.cook = { recipeId: id, step: 0, issueOpen: false, issueKey: null, issueType: null, notice: "",
    wentBad: [], wentBadIds: [], usedBeforeBad: [], photo: false, saved: false, process: [], comment: "" };
  const changed = recipeChanges(id).length > 0;
  log("Cooking", `Started cooking "${recipeById(id).name}"${changed && !adaptedFor(id) ? "" : ` (step 1 of ${cookSteps(id).length})`}`);
  go("cook");
  // Swapped or left out an ingredient on the recipe page: rewrite the recipe before the first step
  if (changed && !adaptedFor(id)) recalibrate(id, 0);
}

function cookNext() {
  const c = state.cook;
  c.step += 1;
  c.issueOpen = false;
  c.notice = "";
  log("Cooking", `Next → step ${c.step + 1} of ${cookSteps(c.recipeId).length}`);
  render({ scrollTop: true });
}

function cookBack() {
  state.cook.step -= 1;
  log("Cooking", `Back → step ${state.cook.step + 1} of ${cookSteps(state.cook.recipeId).length}`);
  state.cook.issueOpen = false;
  render({ scrollTop: true });
}

/* Leave the cooking steps and go back to the recipe page (top-left arrow, or "Back to recipe" on step 1).
   Tapping Cook now again starts from step 1. */
function leaveCooking() {
  const c = state.cook;
  const r = recipeById(c.recipeId);
  log("Cooking", `Left cooking "${r.name}" at step ${c.step + 1} of ${cookSteps(c.recipeId).length}, back to the recipe`);
  state.currentRecipe = c.recipeId;
  c.issueOpen = false;
  go("recipe");
}

function openIssue() {
  state.cook.issueOpen = true;
  state.cook.issueKey = null;
  state.cook.issueAll = false;
  log("Cooking", `Tapped "Ingredient issue?" on step ${state.cook.step + 1}`);
  render();
}

function closeIssue() {
  state.cook.issueOpen = false;
  state.cook.issueKey = null;
  state.cook.issueType = null;
  render();
}

function pickIssueIngredient(key) {
  state.cook.issueKey = key;
  render();
}

/* ---- Recalibrating a recipe after a swap or a left-out ingredient ----
   A step never says "(left out)": when the person swaps or leaves something out, the recipe is rewritten.
   The real AI rewrites the steps, time and difficulty (/api/recalibrate); without it (demo, AI off, a
   failure, today's limit), code takes the ingredient out of the steps (lib/recalibrate.js).
   The swaps themselves stay in state.recipeMods, so the ingredient list, shopping and inventory work as before. */

// What changed in this recipe: [{ ingredient, change: "left out" | "swapped", useInstead }]
function recipeChanges(recipeId) {
  return currentIngredients(recipeId).filter((i) => i.swappedFrom).map((i) => (i.leftOut
    ? { ingredient: i.swappedFrom, change: "left out" }
    : { ingredient: i.swappedFrom, change: "swapped", useInstead: i.name }));
}
const changesKey = (recipeId) => JSON.stringify(recipeChanges(recipeId));

// The rewritten version, if it's still up to date with the person's changes
function adaptedFor(recipeId) {
  const a = (state.adapted || {})[recipeId];
  return a && a.key === changesKey(recipeId) ? a : null;
}

// The steps to cook from: the rewrite when there is one, otherwise the recipe's own steps
function cookSteps(recipeId) {
  const a = adaptedFor(recipeId);
  return a ? a.steps : recipeById(recipeId).steps;
}

// Steps as plain text with swaps written in (left-out ingredients still named, so they can be taken out)
function plainSteps(recipeId) {
  if (adaptedFor(recipeId)) return cookSteps(recipeId).slice();
  const r = recipeById(recipeId);
  const ings = currentIngredients(recipeId);
  const escRe = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return r.steps.map((step) => {
    if (/\{\w+\}/.test(step)) {
      return step.replace(/\{(\w+)\}/g, (m, key) => {
        const ing = ings.find((i) => i.key === key);
        return ing ? (ing.leftOut ? ing.swappedFrom : ing.name).toLowerCase() : m;
      });
    }
    let out = step;
    for (const ing of ings.filter((i) => i.swappedFrom && !i.leftOut)) {
      out = out.replace(new RegExp(`\\b${escRe(ing.swappedFrom)}\\b`, "gi"), ing.name.toLowerCase());
    }
    return out;
  });
}

/* Rewrite the steps from `fromStep` on (steps already cooked stay as they were). Shows a loading card on
   the cooking screen, then the new steps with a note about what changed. */
async function recalibrate(recipeId, fromStep) {
  const r = recipeById(recipeId);
  const before = cookSteps(recipeId).length;
  const beforeMinutes = (adaptedFor(recipeId) || r).minutes;
  const steps = plainSteps(recipeId);
  const changes = recipeChanges(recipeId);
  const key = changesKey(recipeId);
  const what = changes.map((ch) => (ch.change === "swapped" ? `${ch.useInstead.toLowerCase()} instead of ${ch.ingredient.toLowerCase()}` : `no ${ch.ingredient.toLowerCase()}`)).join(", ");
  const c = state.cook;
  if (c && c.recipeId === recipeId) { c.recalibrating = `Updating the recipe for your changes (${what})...`; render(); }

  let result = null;
  let why = "";
  if (BACKEND.mode === "real") {
    try {
      const res = await apiFetch("/api/recalibrate", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          recipe: { name: r.name, cuisine: r.cuisine, minutes: beforeMinutes, difficulty: (adaptedFor(recipeId) || r).difficulty,
            ingredients: currentIngredients(recipeId).filter((i) => !i.leftOut).map((i) => ({ name: i.name, qty: i.qty })), steps },
          stepsDone: fromStep, changes,
          prefs: { allergies: state.prefs.allergies, skill: state.prefs.skill },
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "The AI couldn't rewrite the recipe.");
      result = { steps: steps.slice(0, fromStep).concat(data.remainingSteps), minutes: data.minutes, difficulty: data.difficulty, note: data.note, by: data.model };
    } catch (error) {
      why = error.message;
    }
  } else {
    why = "real AI is off";
  }
  if (!result) {
    // Code-only: take each left-out ingredient out of the steps not cooked yet
    let rest = steps.slice(fromStep);
    for (const ch of changes.filter((x) => x.change === "left out")) rest = FFRecalibrate.removeIngredient(rest, ch.ingredient);
    if (!rest.length) rest = ["Finish the dish with what you have, season to taste, and serve."];
    result = { steps: steps.slice(0, fromStep).concat(rest), minutes: beforeMinutes, difficulty: (adaptedFor(recipeId) || r).difficulty,
      note: `Steps updated for your changes (${what}).`, by: "code" };
  }
  state.adapted = state.adapted || {};
  state.adapted[recipeId] = { key, steps: result.steps, minutes: result.minutes, difficulty: result.difficulty, note: result.note };
  log("AI", `Recalibrated "${r.name}" (${what}) by ${result.by === "code" ? `code (${why})` : `real AI (${result.by})`}: ` +
    `${before} → ${result.steps.length} steps, ${beforeMinutes} → ${result.minutes} min${result.note ? `. ${result.note}` : ""}`);
  if (c && c.recipeId === recipeId) {
    c.recalibrating = "";
    c.step = Math.min(c.step, result.steps.length - 1);
    const time = result.minutes !== beforeMinutes ? ` Now about ${result.minutes} min.` : "";
    c.notice = `${escapeHtml(result.note || "Recipe updated for your changes.")}${time}`;
    if (state.screen === "cook") render({ scrollTop: true });
  }
}

/* Mid-recipe: "Don't have it" or "Went bad" → update inventory, then offer swaps. With no swaps, cook without it. */
function reportIssue(type) {
  const c = state.cook;
  const ing = currentIngredients(c.recipeId).find((i) => i.key === c.issueKey);
  const label = type === "wentBad" ? "Went bad, threw it out" : "Don't have it";
  log("Cooking", `Ingredient issue on step ${c.step + 1}: ${ing.name}: "${label}"`);

  const item = state.inventory.find((i) => i.id === ing.invId);
  if (item) {
    item.status = type === "wentBad" ? "spoiled" : "missing";
    log("Inventory", `${item.name} ${type === "wentBad" ? "marked spoiled" : "marked missing"} in inventory`);
  }
  if (type === "wentBad") {
    c.wentBad.push(ing.name.toLowerCase());
    if (ing.invId) c.wentBadIds.push(ing.invId);
    log("Inventory", `Spoilage data recorded: ${ing.name} went bad (estimate was "${item ? item.freshness : "n/a"}"), used to improve future freshness estimates`);
  }
  c.issueType = type;
  state.currentRecipe = c.recipeId;          // swap suggestions are looked up for this recipe
  render();
}

// Swaps that still make sense: not the food that just went missing, and not something else they don't have
function issueSwaps(ing) {
  const original = recipeById(state.cook.recipeId).ingredients.find((i) => i.key === ing.key);
  const list = AI.swapOptions(original.key);
  const usable = (list.allowed || []).filter((o) => o.name !== "Leave it out" && (!o.invId || (inventoryItem(o.invId) && o.invId !== ing.invId)));
  return { ...list, usable };
}

function issueSwapChoice(ing) {
  const c = state.cook;
  const { usable, loading } = issueSwaps(ing);
  const name = escapeHtml(ing.name.toLowerCase());
  if (loading) {
    return `<div class="question-card issue-sheet"><div class="q-title">No ${name}</div>
      <div class="loading-card small"><div class="spinner"></div><span>Finding swaps that fit this recipe...</span></div></div>`;
  }
  // No swaps: recalibrate without it right away
  if (!usable.length) { setTimeout(() => chooseIssueSwap(-1), 0); return `<div class="question-card issue-sheet"><div class="q-title">No ${name}. Updating the recipe without it...</div></div>`; }
  return `
    <div class="question-card issue-sheet">
      <div class="q-title">No ${name}? Use one of these instead</div>
      ${usable.map((o, n) => `<button class="swap-option ${n === 0 ? "best" : ""}" onclick="chooseIssueSwap(${n})">
        <span><b>${escapeHtml(o.name)}</b>${n === 0 ? ` <span class="best-tag">Suggested</span>` : ""}<small>${escapeHtml(o.note || "")}${o.invId && inventoryItem(o.invId) && !/fridge|kitchen/i.test(o.note || "") ? " · in your kitchen" : ""}</small></span>
        <span class="use">Use</span></button>`).join("")}
      <button class="btn ghost block" onclick="chooseIssueSwap(-1)">Cook without it</button>
    </div>`;
}

/* The person picked a swap (index into the usable list) or "Cook without it" (-1): record it, then
   rewrite the steps they haven't cooked yet. */
function chooseIssueSwap(index) {
  const c = state.cook;
  if (!c.issueKey) return;                    // already handled
  const ing = currentIngredients(c.recipeId).find((i) => i.key === c.issueKey);
  const option = index >= 0 ? issueSwaps(ing).usable[index] : null;
  const sub = option ? { ...option, leftOut: false } : { name: "Leave it out", invId: null, allergens: [], leftOut: true };
  const original = recipeById(c.recipeId).ingredients.find((i) => i.key === ing.key);
  recipeMods(c.recipeId)[ing.key] = { status: "swapped", sub };
  if (original.name !== ing.name) log("Cooking", `(${ing.name} had replaced ${original.name} earlier)`);
  log("Cooking", option ? `Chose ${sub.name} instead of ${ing.name}` : `Chose to cook without ${ing.name}`);
  // Another ingredient in this recipe backed by the same food (e.g. extra tomatoes swapped in for spinach) is gone too
  if (ing.invId) {
    currentIngredients(c.recipeId).filter((i) => i.key !== ing.key && i.invId === ing.invId && !i.leftOut).forEach((other) => {
      recipeMods(c.recipeId)[other.key] = { status: "swapped", sub: { name: "Leave it out", invId: null, allergens: [], leftOut: true } };
      log("Cooking", `Also left out ${other.name}: it was the same food`);
    });
  }
  c.lastIssueLeftOut = !option;
  c.issueOpen = false;
  c.issueKey = null;
  c.issueType = null;
  recalibrate(c.recipeId, c.step);
}

function cookDone() {
  const c = state.cook;
  const r = recipeById(c.recipeId);
  const usedItems = currentIngredients(c.recipeId).map((i) => inventoryItem(i.invId)).filter(Boolean);
  const unique = [...new Map(usedItems.map((i) => [i.id, i])).values()];
  c.usedBeforeBad = unique.filter((i) => ["urgent", "soon"].includes(i.urgency)).map((i) => i.name.toLowerCase().replace("baby ", ""));
  unique.forEach((i) => { i.status = "used"; });
  c.used = unique.map((i) => i.id);
  log("Cooking", `Tapped Done: finished cooking "${r.name}" (cooking flow completed)`);
  log("Inventory", `Deducted used ingredients: ${unique.map((i) => i.name).join(", ") || "none"}`);
  log("AI", `Completion summary: used before they went bad: ${c.usedBeforeBad.join(", ") || "none"}${c.wentBad.length ? `; went bad: ${c.wentBad.join(", ")}` : ""}`);
  c.usedItems = unique.map((i) => ({ id: i.id, name: i.name, emoji: i.emoji, urgency: i.urgency }));
  // Tonight's list is out of date now: the dish is cooked and its food is used. Whichever way the
  // person gets back to Tonight (button or tab bar), it reloads once without them.
  if (BACKEND.available) state.recentlyCooked = [c.recipeId, ...(state.recentlyCooked || []).filter((x) => x !== c.recipeId)].slice(0, 10);
  state.tonight = null;
  state.home.stale = true;
  if (BACKEND.available && BACKEND.signedIn) saveMeal();
  go("wrapUp");
}

/* Save the cooked meal: what was used (and how close to going off), swaps, anything that went bad */
async function saveMeal() {
  const c = state.cook;
  const swaps = currentIngredients(c.recipeId).filter((i) => i.swappedFrom)
    .map((i) => (i.leftOut ? `left out ${i.swappedFrom}` : `${i.swappedFrom} → ${i.name}`));
  try {
    const res = await apiFetch("/api/meals", { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ recipeId: c.recipeId, recipeName: recipeById(c.recipeId).name, usedItems: c.usedItems, swaps, wentBad: c.wentBad,
        source: ((state.recFrom || {})[c.recipeId] || {}).source || (state.saved.includes(c.recipeId) ? "saved" : null),
        recId: ((state.recFrom || {})[c.recipeId] || {}).recId || null }) });
    const data = await res.json();
    if (res.ok) c.mealId = data.id;
  } catch {}
  // Progress, learning and the follow-up all come from history: refresh it now the meal is saved
  try {
    const res = await apiFetch(`/api/history?${dayQuery()}`);
    if (res.ok && typeof applyHistory === "function") applyHistory(await res.json());
  } catch {}
}

async function patchMeal(mealId, body) {
  if (!mealId || !BACKEND.available) return true;
  try {
    const res = await apiFetch(`/api/meals/${encodeURIComponent(mealId)}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    return res.ok;
  } catch { return false; }
}

/* Step 6: wrap up */
// A photo of the meal, shown on the wrap-up screen only. Kept in the browser, never uploaded
// (the privacy policy promises no photo storage).
function addPhoto(input) {
  const file = input && input.files && input.files[0];
  if (!file) return;
  if (!/^image\//.test(file.type)) return toast("That isn't a photo. Try another file.");
  if (state.cook.photoUrl) URL.revokeObjectURL(state.cook.photoUrl);
  state.cook.photoUrl = URL.createObjectURL(file);
  state.cook.photo = true;
  log("Cooking", "Added a photo of the meal (kept on this device)");
  render();
}

function saveToCookbook() {
  const c = state.cook;
  c.saved = true;
  updateCookbookEntry();
  const entry = state.cookbook[state.cookbook.length - 1];
  log("Cooking", `Saved "${entry.name}" to cookbook${entry.swaps.length ? ` with changes: ${entry.swaps.join("; ")}` : ""}${entry.photo ? " (with photo)" : ""}`);
  render();
}

function updateCookbookEntry() {
  const c = state.cook;
  const swaps = currentIngredients(c.recipeId).filter((i) => i.swappedFrom)
    .map((i) => (i.leftOut ? `left out ${i.swappedFrom}` : `${i.swappedFrom} → ${i.name}`));
  const entry = { recipeId: c.recipeId, name: recipeById(c.recipeId).name, swaps, photo: c.photo };
  state.cookbook = state.cookbook.filter((e) => e.recipeId !== c.recipeId).concat(entry);
}

// "Would you make it again?" Saved on the meal as soon as it's tapped; it feeds "% would make again"
function setMakeAgain(value) {
  const c = state.cook;
  const box = document.getElementById("processComment");
  if (box) c.comment = box.value;
  c.makeAgain = c.makeAgain === value ? null : value;
  log("Feedback", `Would make "${recipeById(c.recipeId).name}" again: ${c.makeAgain == null ? "cleared" : c.makeAgain ? "Yes" : "No"}`);
  if (c.makeAgain != null && c.mealId) patchMeal(c.mealId, { makeAgain: c.makeAgain }).then((ok) => { if (ok) c.makeAgainSent = c.makeAgain; });
  render();
}

function toggleProcess(n) {
  const c = state.cook;
  const p = SIM.wrapUp.processPrompts[n];
  c.comment = document.getElementById("processComment").value;
  c.process = c.process.includes(p) ? c.process.filter((x) => x !== p) : c.process.concat(p);
  render();
}

function finishWrapUp() {
  const c = state.cook;
  c.comment = document.getElementById("processComment").value.trim();
  log("Feedback", `Cooking-process feedback: ${c.process.join(", ") || "no prompts tapped"}${c.comment ? `; comment: "${c.comment}"` : ""}`);
  log("Cooking", `Cooking outcome: completed with Done${c.photo ? ", photo added" : ", no photo"}${c.saved ? ", saved to cookbook" : ""}`);
  const notes = [c.process.join(", "), c.comment].filter(Boolean).join(". ");
  if (notes) patchMeal(c.mealId, { notes });
  // Sent on its own, so a server without the make_again column still saves the notes
  if (c.makeAgain != null && c.makeAgainSent !== c.makeAgain) patchMeal(c.mealId, { makeAgain: c.makeAgain });
  go("later");
}

/* ---- Step 7: Later follow-up. Live, the follow-up is asked on the next visit from tomorrow on
   (or now, if they'd rather). In the plain-file demo, "Next day" simulates the notification. ---- */
screens.later = () => {
  const L = SIM.later;
  if (BACKEND.available) {
    return `
      <div class="later-hero"><div class="icon-hero">${icon("moon")}</div><h2>${L.title}</h2>
        <p class="muted center">Tomorrow, we'll ask how it went and what's left in your fridge.</p></div>
      <button class="btn primary block" onclick="keepCooking()">Back to recipes</button>
      <button class="btn ghost block" onclick="openFollowUp()">Tell us how it went now</button>`;
  }
  return `
    <div class="later-hero"><div class="icon-hero">${icon("moon")}</div><h2>${L.title}</h2><p class="muted center">${L.body}</p></div>
    <button class="btn primary block" onclick="nextDay()">${L.nextDayButton}</button>
    <p class="muted center small-text">Tap to simulate tomorrow morning.</p>`;
};

screens.notification = () => {
  const L = SIM.later;
  const r = recipeById(state.cook.recipeId);
  return `
    <div class="later-hero"><p class="muted center">${L.notificationTime}</p></div>
    <button class="notification" onclick="openFollowUp()">
      <span class="notif-icon">${icon("leaf")}</span>
      <span><b>${L.notificationApp}</b><small>${escapeHtml(L.notificationText.replace("{recipe}", r.name))}</small></span>
    </button>
    <p class="muted center small-text">Tap the notification to open it.</p>`;
};

/* Perishables the user used (ask what happened) and ones about to expire that weren't used (ask if still there).
   For a meal cooked on an earlier visit, the used items come from the saved meal (they're off the list now). */
function followUpItems() {
  const meal = state.follow.meal;
  const usedIds = meal.usedIds || [];
  const used = meal.usedItems && meal.usedItems.length
    ? meal.usedItems.map((u) => state.inventory.find((i) => i.id === u.id) || { ...u, fromMeal: true })
    : state.inventory.filter((i) => usedIds.includes(i.id) || (meal.wentBadIds || []).includes(i.id));
  const usedSet = new Set(used.map((i) => i.id));
  const candidates = state.inventory.filter((i) => !usedSet.has(i.id) && !["used", "spoiled", "missing"].includes(i.status));
  const soon = candidates.filter((i) => ["urgent", "soon"].includes(i.urgency));
  const rest = candidates.filter((i) => !soon.includes(i) && i.highRisk);
  return { used, still: soon.concat(rest).slice(0, 3) };
}

screens.followUp = () => {
  const F = SIM.followUp;
  const f = state.follow;
  const r = { name: f.meal.recipeName || (recipeById(f.meal.recipeId) || {}).name || "Your meal" };
  const items = followUpItems();
  const faces = F.tasteOptions.map((o, n) => `
    <button class="face ${f.taste === n ? "on" : ""}" onclick="pickTaste(${n})"><span>${o.face}</span><small>${o.label}</small></button>`).join("");
  const usedRows = items.used.map((i) => `
    <div class="fu-row"><div class="fu-name">${escapeHtml(i.name)}</div>
      <div class="chips">${F.ingredientOptions.map((o) => chip(o, f.ingredients[i.id] === o, `answerIngredient('${i.id}', '${o}')`, "small")).join("")}</div></div>`).join("");
  const stillRows = items.still.map((i) => `
    <div class="fu-row"><div class="fu-name">${escapeHtml(i.name)} <span class="qty">· ${escapeHtml(i.freshness.charAt(0).toLowerCase() + i.freshness.slice(1))}</span></div>
      <div class="chips">${F.stillHaveOptions.map((o) => chip(o, f.still[i.id] === o, `answerStill('${i.id}', '${o.replace(/'/g, "\\'")}')`, "small")).join("")}</div></div>`).join("");
  return `
    <h2>${F.title}</h2>
    <p class="muted">${escapeHtml(r.name)}</p>
    <div class="quiz-block"><h4>${F.tasteQuestion}</h4><div class="faces">${faces}</div></div>
    <div class="quiz-block"><h4>${F.recipeQuestion}</h4>
      <div class="chips">${F.recipePrompts.map((p, n) => chip(p, f.recipe.includes(p), `toggleRecipePrompt(${n})`)).join("")}</div></div>
    ${usedRows ? `<div class="quiz-block"><h4>${F.ingredientsQuestion}</h4>${usedRows}</div>` : ""}
    ${stillRows ? `<div class="quiz-block still"><h4>${F.stillHaveTitle}</h4><p class="hint">${F.stillHaveHint}</p>${stillRows}</div>` : ""}
    <textarea id="followComment" placeholder="${escapeHtml(F.commentPlaceholder)}">${escapeHtml(f.comment)}</textarea>
    <button class="btn primary block" onclick="saveFollowUp()" ${f.saving ? "disabled" : ""}>${f.saving ? "Saving..." : F.saveButton}</button>
    ${f.meal.id && BACKEND.available ? `<button class="link" onclick="skipFollowUp()">Skip this one</button>` : ""}`;
};

/* ---- Step 8: Progress (simulated numbers; no money-saved estimates) ---- */
screens.progress = () => {
  const P = SIM.progress;
  const n = state.progress;
  const live = BACKEND.available && state.history;
  const SINGULAR = { itemsUsedBeforeBad: "Item used before it went bad", mealsCookedAtHome: live ? "Meal cooked with FridgeFit" : "Meal cooked at home", itemsThrownOut: "Item went bad before you could use it" };
  const labels = { ...P.labels, mealsCookedAtHome: live ? "Meals cooked with FridgeFit" : P.labels.mealsCookedAtHome, itemsThrownOut: "Items that went bad before you could use them" };
  const icons = { itemsUsedBeforeBad: icon("leaf"), mealsCookedAtHome: icon("utensils"), averageRating: icon("sparkle"), itemsThrownOut: icon("trash") };
  const keys = live ? ["itemsUsedBeforeBad", "mealsCookedAtHome", "itemsThrownOut", "averageRating"] : ["itemsUsedBeforeBad", "mealsCookedAtHome", "averageRating"];
  const rows = keys.map((k) => `
    <div class="progress-tile"><span class="progress-icon">${icons[k]}</span>
      <div><div class="progress-num">${escapeHtml(String(n[k]))}</div><div class="progress-label">${n[k] === 1 && SINGULAR[k] ? SINGULAR[k] : labels[k]}</div></div>${k === "itemsThrownOut" ? "" : `<span class="progress-check">${icon("check")}</span>`}</div>`).join("");
  return `
    <div class="done-hero"><h1>${P.title}</h1><p class="muted">${live ? "Counted from your own meals and groceries" : P.subtitle}</p></div>
    ${rows}
    ${live ? "" : `<p class="muted center small-text">${P.simulatedNote}</p>`}
    <div class="note-card">${icon("leaf")}<span>${P.encouragement}</span></div>
    <button class="btn primary block" onclick="keepCooking()">${P.keepCookingButton}</button>`;
};

/* Step 7 actions */
function nextDay() {
  log("Follow-up", "Tapped “Next day” (simulated notification: “" + SIM.later.notificationText.replace("{recipe}", recipeById(state.cook.recipeId).name) + "”)");
  go("notification");
}

/* The follow-up for the meal just cooked, or for a meal saved on an earlier visit (`pending`, from the server) */
function openFollowUp(pending) {
  const c = state.cook;
  const meal = pending
    ? { id: pending.id, recipeId: pending.recipeId, recipeName: pending.recipeName, usedItems: pending.usedItems || [], wentBadIds: [] }
    : { id: c.mealId, recipeId: c.recipeId, recipeName: recipeById(c.recipeId).name, usedItems: c.usedItems || [], usedIds: c.used || [], wentBadIds: c.wentBadIds || [] };
  state.follow = { taste: null, recipe: [], ingredients: {}, still: {}, comment: "", meal };
  // Anything the user already threw out while cooking arrives pre-answered as "Went bad"
  state.inventory.filter((i) => meal.wentBadIds.includes(i.id)).forEach((i) => { state.follow.ingredients[i.id] = "Went bad"; });
  log("Follow-up", `Opened the follow-up for "${meal.recipeName}"${pending ? " (cooked on an earlier visit)" : ""}`);
  go("followUp");
}

async function skipFollowUp() {
  const meal = state.follow.meal;
  await patchMeal(meal.id, { skipFollowUp: true });
  state.pendingFollowUp = null;
  log("Follow-up", `Skipped the follow-up for "${meal.recipeName}"`);
  keepCooking();
}

function pickTaste(n) {
  const o = SIM.followUp.tasteOptions[n];
  state.follow.comment = document.getElementById("followComment").value;
  state.follow.taste = n;
  log("Follow-up", `Taste: ${o.face} ${o.label}`);
  render();
}

function toggleRecipePrompt(n) {
  const f = state.follow;
  const p = SIM.followUp.recipePrompts[n];
  f.comment = document.getElementById("followComment").value;
  f.recipe = f.recipe.includes(p) ? f.recipe.filter((x) => x !== p) : f.recipe.concat(p);
  log("Follow-up", `Recipe feedback ${f.recipe.includes(p) ? "added" : "removed"}: ${p}`);
  render();
}

function answerIngredient(id, answer) {
  let item = state.inventory.find((i) => i.id === id);
  state.follow.comment = document.getElementById("followComment").value;
  state.follow.ingredients[id] = answer;
  if (!item) {
    // A meal from an earlier visit: the item is already off the list. "Some left" puts it back.
    const u = (state.follow.meal.usedItems || []).find((x) => x.id === id) || { name: "Leftovers" };
    if (answer === "Some left") {
      const back = { ...makeUserItem(u.name, "some", "soon", "Left over after cooking"), id };
      state.inventory.push(back);
      log("Inventory", `${u.name}: "Some left". Back on the list (use within a few days)`);
    } else {
      log("Inventory", `${u.name}: "${answer}"${answer === "Went bad" ? " (recorded as spoilage data)" : ""}`);
    }
    return render();
  }
  if (answer === "Went bad") {
    item.status = "spoiled";
    log("Inventory", `${item.name}: "Went bad". Recorded as spoilage data (estimate was "${item.freshness}")`);
  } else if (answer === "Some left") {
    item.status = "confirmed";
    log("Inventory", `${item.name}: "Some left". Kept in inventory (a little is still in the fridge)`);
  } else {
    item.status = "used";
    log("Inventory", `${item.name}: "${answer}". Removed from inventory`);
  }
  render();
}

function answerStill(id, answer) {
  const item = state.inventory.find((i) => i.id === id);
  state.follow.comment = document.getElementById("followComment").value;
  state.follow.still[id] = answer;
  item.status = answer === "Still have it" ? "confirmed" : "missing";
  log("Inventory", `Still have these? ${item.name}: "${answer}"${answer === "It's gone" ? " (removed from inventory)" : " (kept in inventory)"}`);
  render();
}

async function saveFollowUp() {
  const f = state.follow;
  const F = SIM.followUp;
  const c = state.cook;
  const r = recipeById(f.meal.recipeId) || { name: f.meal.recipeName, predictedRating: null };
  f.comment = document.getElementById("followComment").value.trim();
  const taste = f.taste === null ? null : F.tasteOptions[f.taste];
  log("Feedback", `Follow-up saved: taste ${taste ? taste.label : "not answered"}; recipe: ${f.recipe.join(", ") || "none"}${f.comment ? `; comment: "${f.comment}"` : ""}`);
  log("AI", `Learning from feedback: ${taste ? `rated ${taste.score}/5` : "no taste rating given"}${f.recipe.includes("Make again") ? "; 'Make again': will suggest this recipe again" : ""}${f.recipe.includes("Took longer") ? "; 'Took longer': will favor quicker recipes" : ""}`);

  // Live: save it with the meal, then show progress from the person's own history
  if (BACKEND.available && BACKEND.signedIn) {
    f.saving = true;
    render();
    const nameOf = (id) => ((state.inventory.find((i) => i.id === id) || (f.meal.usedItems || []).find((u) => u.id === id) || {}).name || id);
    const ok = await patchMeal(f.meal.id, {
      ...(taste ? { rating: taste.score } : {}),
      followUp: {
        taste: taste ? taste.label : null,
        recipe: f.recipe,
        ingredients: Object.fromEntries(Object.entries(f.ingredients).map(([id, a]) => [nameOf(id), a])),
        still: Object.fromEntries(Object.entries(f.still).map(([id, a]) => [nameOf(id), a])),
        comment: f.comment,
      },
    });
    f.saving = false;
    if (!ok) { toast("Couldn't save your feedback. Check your connection and try again."); return render(); }
    state.pendingFollowUp = null;
    try {
      const res = await apiFetch(`/api/history?${dayQuery()}`);
      if (res.ok) applyHistory(await res.json());
    } catch {}
    const p = (state.history || {}).progress;
    if (p) {
      state.progress = {
        itemsUsedBeforeBad: p.itemsUsedBeforeBad,
        mealsCookedAtHome: p.mealsCooked,
        itemsThrownOut: p.itemsThrownOut,
        averageRating: p.averageRating == null ? "Not rated yet" : `${p.averageRating.toFixed(1)} / 5`,
      };
      log("Progress", `Your progress: ${p.itemsUsedBeforeBad} items used before they went bad, ${p.mealsCooked} meals cooked, ${p.itemsThrownOut} thrown out, average rating ${state.progress.averageRating}`);
    }
    go("progress");
    toast(F.thanks);
    return;
  }

  // Plain-file demo: simulated progress, the past week's numbers + tonight's results
  toast(F.thanks);
  const score = taste ? taste.score : r.predictedRating;
  if (!state.stats) state.stats = { ...SIM.progress.base };
  state.stats.itemsUsedBeforeBad += c.usedBeforeBad.length;
  state.stats.mealsCookedAtHome += 1;
  state.stats.ratingsSum += score;
  state.stats.ratingsCount += 1;
  state.progress = {
    itemsUsedBeforeBad: state.stats.itemsUsedBeforeBad,
    mealsCookedAtHome: state.stats.mealsCookedAtHome,
    averageRating: (state.stats.ratingsSum / state.stats.ratingsCount).toFixed(1) + " / 5",
  };
  log("Progress", `Opened "Your FridgeFit Progress": ${state.progress.itemsUsedBeforeBad} items used before they went bad, ${state.progress.mealsCookedAtHome} meals cooked at home, average rating ${state.progress.averageRating} (simulated numbers)`);
  go("progress");
  toast(F.thanks);
}

function keepCooking() {
  const id = state.cook && state.cook.recipeId;
  // Just cooked, so don't suggest it again right away. Live, that's "recently cooked" (it can come back
  // later, especially if they rated it well); in the demo it's added to rejected as before.
  if (id && BACKEND.available) state.recentlyCooked = [id, ...(state.recentlyCooked || []).filter((x) => x !== id)].slice(0, 10);
  else if (id && !state.rejected.includes(id)) state.rejected.push(id);
  state.tonight = null;
  state.home.stale = false;                             // reloading here, so go("home") mustn't reload again
  state.home.query = "";
  state.home.chip = null;
  log("Progress", "Tapped “Keep cooking”: returned to tonight's suggested recipes");
  showTonight("Back to tonight (after cooking)");
  go("home");
}

/* =========================== 7. RENDER =========================== */
function renderAppBar() {
  const setupScreens = ["quizPrefs", "quizTaste", "addGroceries", "receipt", "receiptPhoto", "fridgePhoto", "email", "pasteReceipt", "gmailRequest", "forward", "outlook", "scanReview", "perishables"];
  // After setup, the grocery and taste screens are reached from home, so "back" goes home
  const done = state.setupDone;
  let back = { quizPrefs: done ? "home" : null, quizTaste: "quizPrefs", addGroceries: done ? "home" : "quizTaste", receipt: "addGroceries", fridgePhoto: "addGroceries", receiptPhoto: "addGroceries", email: "addGroceries", pasteReceipt: "addGroceries", gmailRequest: "addGroceries", forward: "addGroceries", outlook: "addGroceries", scanReview: "addGroceries", perishables: done ? "home" : state.receiptStage === "scanned" ? "receipt" : "addGroceries", recipe: "home", progress: "home", recipeAdd: "saved", recipeForm: state.recipeDraft && state.recipeDraft.id ? "recipe" : "recipeAdd" }[state.screen];
  const tabs = tabList();
  // Detail screens keep the tab bar, with their section highlighted, so any tab is one tap away
  const parent = { recipe: state.recipeFrom || "home", recipeAdd: "saved", recipeForm: "saved", progress: "account", help: state.setupDone ? "account" : null }[state.screen];
  if (state.screen === "recipe" && back) back = state.recipeFrom || "home";
  const onTab = tabs.some((t) => t.screen === state.screen);
  const withTabs = onTab || (!!parent && tabs.some((t) => t.screen === parent));
  const active = onTab ? state.screen : parent;
  document.getElementById("appbar").innerHTML = onTab
    ? `<div class="brand">${BRAND}</div><span class="appbar-note"></span>`
    : `
    ${state.screen === "cook" ? `<button class="back" onclick="leaveCooking()" aria-label="Back to the recipe">${icon("back")}</button>`
      : back ? `<button class="back" onclick="go('${back}')" aria-label="Back">${icon("back")}</button>` : `<span class="back-spacer"></span>`}
    <div class="brand">${BRAND}</div>
    ${setupScreens.includes(state.screen) || typeof accountButton !== "function"
      ? `<span class="appbar-note">${setupScreens.includes(state.screen) && !done ? "Setup" : ""}</span>`
      : accountButton()}`;
  const bar = document.getElementById("tabbar");
  bar.classList.toggle("show", withTabs);
  bar.innerHTML = withTabs ? tabs.map((t) => (`<button class="tab ${t.screen === active ? "on" : ""}" onclick="${t.screen === active && !onTab ? `go('${t.screen}')` : t.onclick}" ${t.screen === active ? 'aria-current="page"' : ""}>${icon(t.icon)}${t.label}</button>`)).join("") : "";
}

/* Bottom tabs, once setup is done. Account only for signed-in (non-local) users. */
function tabList() {
  if (!state.setupDone) return [];
  const tabs = [
    { screen: "home", label: "Today", icon: "home", onclick: "state.screen === 'home' ? backToTonight() : go('home')" },
    { screen: "perishables", label: "Kitchen", icon: "fridge", onclick: "go('perishables')" },
    { screen: "shopping", label: (typeof shoppingOpen === "function" && shoppingOpen().length) ? `List (${shoppingOpen().length})` : "List", icon: "clipboard", onclick: "go('shopping')" },
    { screen: "saved", label: "Cookbook", icon: "book", onclick: "go('saved')" },
  ];
  if (BACKEND.signedIn && !(BACKEND.user && BACKEND.user.local) && typeof openAccount === "function") {
    tabs.push({ screen: "account", label: "Account", icon: "user", onclick: "openAccount()" });
  }
  return tabs;
}

function render(opts = {}) {
  const screenEl = document.getElementById("screen");
  const keepScroll = opts.scrollTop ? 0 : screenEl.scrollTop;   // keep place when tapping chips
  document.querySelector(".phone").classList.toggle("cooking", state.screen === "cook");   // layout only: same colors as every other screen
  renderAppBar();
  screenEl.innerHTML = `<div class="screen-inner">${screens[state.screen]()}</div>`;
  screenEl.scrollTop = keepScroll;
  renderAddSheet();
  if (typeof afterRender === "function") afterRender();   // account.js: save whatever changed
}

/* Start */
if (window.innerWidth < 900) document.body.classList.add("log-hidden");
renderLog();
render();
