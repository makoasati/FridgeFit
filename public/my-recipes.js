/*
 * FridgeFit: recipes people add themselves (Cookbook → "Add a recipe").
 *   - Type it in, or import it: From a photo (cookbook page, card, screenshot) or From a link. The AI copies
 *     an import into the form (/api/recipe-import); the person checks and edits it, then saves.
 *   - Private by default. "Share with the FridgeFit community" makes it visible to everyone else in search
 *     and "Show similar", marked "Community · untested" until 3 other people cook it and rate it 4 or 5.
 *   - Saved on the server (/api/my-recipes, table user_recipes: see lib/user-recipes.js).
 * Needs the live app (a server). Uses resizeImage() from scan.js and the shared helpers in app.js.
 */

const myRecipes = { ids: [], status: "idle", error: "" };     // status: idle | loading | ready | notSetUp | error

async function loadMyRecipes(force = false) {
  if (!BACKEND.available || (myRecipes.status === "loading") || (myRecipes.status === "ready" && !force)) return;
  myRecipes.status = "loading";
  try {
    const data = await recipeRequest("/api/recipes/mine", {});
    myRecipes.ids = (data.results || []).map((r) => r.recipeId);
    myRecipes.status = data.setUp === false ? "notSetUp" : "ready";
  } catch (error) {
    myRecipes.status = "error";
    myRecipes.error = error.message;
  }
  if (state.screen === "saved") render();
}

/* The little sign on a recipe someone added. Catalog recipes get nothing. */
function communityBadge(r, { long = false } = {}) {
  const c = r && r.community;
  if (!c) return "";
  const tested = c.tested ? `tested by ${c.testedBy} cook${c.testedBy === 1 ? "" : "s"}` : "untested";
  const text = c.mine ? (c.shared ? `Your recipe · shared · ${tested}` : "Your recipe · private") : `Community · ${tested}`;
  const cls = c.mine && !c.shared ? "mine" : c.tested ? "tested" : "untested";
  const note = !long ? "" : c.mine
    ? (c.shared ? `<p class="muted small-text">Others can find it in search, marked "Community" and "untested" until 3 people cook it and rate it 4 or 5.</p>` : "")
    : c.tested
      ? `<p class="muted small-text">Added by someone in the FridgeFit community. ${c.testedBy} people cooked it and rated it 4 or 5.</p>`
      : `<p class="muted small-text">Added by someone in the FridgeFit community and not tested yet: fewer than 3 people have cooked it and rated it 4 or 5. Check the steps and ingredients before you cook.</p>`;
  return `<span class="community-badge ${cls}">${icon(c.mine && !c.shared ? "user" : "book", "sm")}${escapeHtml(text)}</span>${note}`;
}

/* Cookbook: the "Add a recipe" button and the "My recipes" list */
function myRecipesSection() {
  if (!BACKEND.available) return "";
  loadMyRecipes();
  const ids = myRecipes.ids.filter((id) => recipeById(id));
  const list = myRecipes.status === "loading" && !ids.length
    ? `<div class="loading-card small"><div class="spinner"></div><span>Loading your recipes...</span></div>`
    : myRecipes.status === "notSetUp" ? `<p class="muted small-text">Saving your own recipes isn't switched on for this app yet.</p>`
    : myRecipes.status === "error" ? `<p class="muted small-text">Couldn't load your recipes (${escapeHtml(myRecipes.error)}).</p>`
    : ids.map((id) => {
        const r = recipeById(id);
        return `<button class="saved-row" onclick="openRecipe('${id}')">${recipeThumb(r, "saved-emoji")}
          <span><b>${escapeHtml(r.name)}</b><small>${communityBadge(r)}</small></span><span class="chev">${icon("chev")}</span></button>`;
      }).join("");
  return `
    <button class="btn primary block" onclick="startAddRecipe()">${icon("plus")}Add a recipe</button>
    ${ids.length || myRecipes.status !== "ready" ? `<h4 class="group-title">My recipes${ids.length ? ` · ${ids.length}` : ""}</h4>${list}` : ""}`;
}

/* ---- Add a recipe: pick how ---- */
function startAddRecipe() {
  state.recipeImport = { mode: null, busy: false, error: "", url: "" };
  log("Recipe", "Cookbook: tapped Add a recipe");
  go("recipeAdd");
}

screens.recipeAdd = () => {
  const s = state.recipeImport || { mode: null };
  const real = BACKEND.mode === "real";
  if (s.busy) {
    return `<h2>Add a recipe</h2><div class="loading-card"><div class="spinner"></div><span>${s.mode === "link" ? "Reading the recipe on that page..." : "Reading the recipe in your photo..."}</span></div>`;
  }
  const option = (mode, ic, title, hint, disabled) => `<button class="add-option" ${disabled ? "disabled" : ""} onclick="pickRecipeWay('${mode}')">
    <span class="option-icon">${icon(ic)}</span><span><b>${title}</b><small>${hint}</small></span><span class="chev">${icon("chev")}</span></button>`;
  return `
    <h2>Add a recipe</h2>
    <p class="muted">Keep your own recipes next to the ones FridgeFit suggests. They're private unless you choose to share them.</p>
    ${s.error ? `<div class="notice warn">${escapeHtml(s.error)}</div>` : ""}
    ${option("type", "pencil", "Type it in", "Name, ingredients and steps")}
    ${option("photo", "camera", "From a photo", real ? "A cookbook page, a recipe card or a screenshot. AI copies it for you to check." : "Needs the real AI", !real)}
    ${s.mode === "photo" ? `<label class="btn ghost block">${icon("camera")}Choose or take a photo<input type="file" accept="image/*" hidden onchange="importRecipePhoto(this)"></label>` : ""}
    ${option("link", "receipt", "From a link", real ? "A recipe page on the web. AI copies it for you to check." : "Needs the real AI", !real)}
    ${s.mode === "link" ? `<form class="search" onsubmit="event.preventDefault(); importRecipeLink()">
        <input id="recipeLink" type="url" inputmode="url" placeholder="https://..." value="${escapeHtml(s.url || "")}">
        <button class="btn primary small" type="submit">Import</button></form>` : ""}`;
};

function pickRecipeWay(mode) {
  log("Recipe", `Add a recipe → ${{ type: "Type it in", photo: "From a photo", link: "From a link" }[mode]}`);
  if (mode === "type") return openRecipeForm({ origin: "typed" });
  state.recipeImport = { ...state.recipeImport, mode, error: "" };
  render();
  if (mode === "link") document.getElementById("recipeLink")?.focus();
}

async function importRecipePhoto(input) {
  const file = input.files && input.files[0];
  if (!file) return;
  const img = await resizeImage(file);
  await runRecipeImport({ mediaType: img.mediaType, data: img.data }, "photo");
}

async function importRecipeLink() {
  const url = (document.getElementById("recipeLink")?.value || "").trim();
  if (!/^https?:\/\//i.test(url)) { state.recipeImport.url = url; state.recipeImport.error = "Paste the full link, starting with https://"; return render(); }
  state.recipeImport.url = url;
  await runRecipeImport({ url }, "link");
}

async function runRecipeImport(body, mode) {
  state.recipeImport = { ...state.recipeImport, mode, busy: true, error: "" };
  render();
  const started = Date.now();
  try {
    const res = await apiFetch("/api/recipe-import", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    log("AI", `Imported a recipe from a ${mode} in ${((Date.now() - started) / 1000).toFixed(1)}s (${data.model}): "${data.draft.name}", ${data.draft.ingredients.length} ingredients, ${data.draft.steps.length} steps. Opened for checking before saving.`);
    state.recipeImport.busy = false;
    openRecipeForm(data.draft);
  } catch (error) {
    log("AI", `Recipe import from a ${mode} failed: ${error.message}`);
    state.recipeImport = { ...state.recipeImport, busy: false, error: error.message };
    render();
  }
}

/* ---- The form: new, imported (filled in by the AI) or editing one of yours ---- */
const lineFor = (i) => (!i.qty || i.qty === "to taste" ? (i.qty === "to taste" ? `${i.name}, to taste` : i.name) : `${i.qty} ${i.name}`);

function openRecipeForm(d, id = null) {
  state.recipeDraft = {
    id, origin: d.origin || "typed", sourceUrl: d.sourceUrl || null, allergens: d.allergens || [],
    name: d.name || "", cuisine: d.cuisine || "", minutes: d.minutes || "", difficulty: d.difficulty || "", servings: d.servings || "",
    ingredients: (d.ingredients || []).map(lineFor).join("\n"), steps: (d.steps || []).join("\n"),
    shared: !!d.shared, error: "", saving: false,
  };
  go("recipeForm");
}

function editMyRecipe(id) {
  const r = recipeById(id);
  log("Recipe", `Editing your recipe "${r.name}"`);
  openRecipeForm({ ...r, origin: r.community.origin, shared: r.community.shared }, id);
}

// Keep what's typed when the form redraws (share switch, difficulty)
function syncRecipeDraft() {
  const d = state.recipeDraft;
  for (const k of ["name", "cuisine", "minutes", "servings", "ingredients", "steps"]) {
    const el = document.getElementById(`rf-${k}`);
    if (el) d[k] = el.value;
  }
}

screens.recipeForm = () => {
  const d = state.recipeDraft;
  const field = (k, label, attrs = "") => `<label>${label}<input id="rf-${k}" value="${escapeHtml(d[k])}" ${attrs}></label>`;
  return `
    <h2>${d.id ? "Edit your recipe" : d.origin === "typed" ? "Your recipe" : "Check the recipe"}</h2>
    ${d.origin !== "typed" && !d.id ? `<div class="notice">AI copied this from your ${d.origin === "photo" ? "photo" : "link"}. Check it before saving, especially the amounts.</div>` : ""}
    ${d.sourceUrl ? `<p class="muted small-text">From <a href="${escapeHtml(d.sourceUrl)}" target="_blank" rel="noopener">${escapeHtml(new URL(d.sourceUrl).hostname)}</a></p>` : ""}
    ${d.error ? `<div class="notice warn">${escapeHtml(d.error)}</div>` : ""}
    <div class="edit-fields recipe-form">
      ${field("name", "Recipe name", 'placeholder="e.g. Grandma\'s lentil soup" maxlength="120"')}
      <div class="row">
        ${field("minutes", "Total minutes", 'type="number" min="1" inputmode="numeric" placeholder="30"')}
        ${field("servings", "Serves", 'type="number" min="1" inputmode="numeric" placeholder="2"')}
      </div>
      ${field("cuisine", "Cuisine (optional)", 'placeholder="e.g. Italian" maxlength="40"')}
      <span class="small-text muted">Difficulty</span>
      <div class="chips">${["Easy", "Medium", "Hard"].map((x) => chip(x, d.difficulty === x, `syncRecipeDraft(); state.recipeDraft.difficulty = state.recipeDraft.difficulty === '${x}' ? '' : '${x}'; render()`)).join("")}</div>
      <label>Ingredients <span class="small-text muted">one per line, amount first: "2 cups rice"</span>
        <textarea id="rf-ingredients" rows="7" placeholder="2 cups rice&#10;1 onion, chopped&#10;Salt, to taste">${escapeHtml(d.ingredients)}</textarea></label>
      <label>Steps <span class="small-text muted">one per line</span>
        <textarea id="rf-steps" rows="7" placeholder="Rinse the rice.&#10;Fry the onion for 5 minutes.">${escapeHtml(d.steps)}</textarea></label>
      <label class="check-row share-row"><input type="checkbox" id="rf-shared" ${d.shared ? "checked" : ""} onchange="syncRecipeDraft(); state.recipeDraft.shared = this.checked; render()">
        <span><b>Share with the FridgeFit community</b><small>Others can find it in search, marked "Community · untested" until 3 people cook it and rate it 4 or 5. Your name isn't shown.</small></span></label>
    </div>
    <button class="btn primary block" onclick="saveMyRecipe()" ${d.saving ? "disabled" : ""}>${d.saving ? "Saving..." : "Save recipe"}</button>
    ${d.id ? `<button class="btn ghost block danger-text" onclick="deleteMyRecipe('${d.id}')">Delete recipe</button>` : ""}`;
};

async function saveMyRecipe() {
  syncRecipeDraft();
  const d = state.recipeDraft;
  const lines = (t) => String(t || "").split("\n").map((s) => s.trim()).filter(Boolean);
  d.saving = true; d.error = ""; render();
  try {
    const res = await apiFetch("/api/my-recipes", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...rankContext([]), id: d.id, recipe: {
        name: d.name, cuisine: d.cuisine, minutes: d.minutes, servings: d.servings, difficulty: d.difficulty,
        ingredients: lines(d.ingredients), steps: lines(d.steps), allergens: d.allergens, origin: d.origin, sourceUrl: d.sourceUrl, shared: d.shared,
      } }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    rememberRecipes(data.recipes);
    if (!myRecipes.ids.includes(data.id)) myRecipes.ids.unshift(data.id);
    if (myRecipes.status !== "ready") myRecipes.status = "ready";
    log("Recipe", `${d.id ? "Updated" : "Added"} your recipe "${d.name.trim()}" (${d.origin === "typed" ? "typed in" : `imported from a ${d.origin}`}, ${d.shared && !data.sharedBlocked ? "shared with the community" : "private"})`);
    if (data.sharedBlocked) toast("Demo accounts can't share recipes. Saved as private.");
    state.recipeDraft = null;
    state.recipeFrom = "saved";
    openRecipe(data.id);
  } catch (error) {
    d.saving = false; d.error = error.message; render();
  }
}

async function deleteMyRecipe(id) {
  const r = recipeById(id);
  if (!confirm(`Delete "${r ? r.name : "this recipe"}"? This can't be undone.`)) return;
  try {
    const res = await apiFetch(`/api/my-recipes?id=${encodeURIComponent(id)}`, { method: "DELETE" });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    myRecipes.ids = myRecipes.ids.filter((x) => x !== id);
    state.saved = state.saved.filter((x) => x !== id);
    log("Recipe", `Deleted your recipe "${r ? r.name : id}"`);
    state.recipeDraft = null;
    go("saved");
  } catch (error) {
    toast(error.message);
  }
}
