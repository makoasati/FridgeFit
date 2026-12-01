/*
 * FridgeFit: recipes people add themselves (Cookbook → "Add a recipe"), and the numbers on every recipe.
 *   - Paste a link, paste the text (select all on a recipe page), add photos or screenshots (up to 5), or
 *     type it in. The AI copies an import into the form (/api/recipe-import) as clear steps; the person
 *     checks and edits it, then saves.
 *   - "Share with the FridgeFit community" is on by default. A shared recipe goes public once the AI check
 *     passes (real, complete, safe, not offensive, not a duplicate); then everyone can get it in tonight's
 *     picks, search and "Show similar", with the "Added by community" badge. Others can report it.
 *   - Every recipe shows "N saves · N% would make again" (the % once 3 people have answered at wrap-up).
 *   - Saved on the server (/api/my-recipes, table user_recipes: see lib/user-recipes.js).
 * Needs the live app (a server). Uses resizeImage() from scan.js and the shared helpers in app.js.
 */

const myRecipes = { ids: [], status: "idle", error: "" };     // status: idle | loading | ready | notSetUp | error
const MAX_RECIPE_PHOTOS = 5;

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

/* "128 saves · 92% would make again" on every recipe, once there's something to show */
function recipeStatsLine(r, { long = false } = {}) {
  const s = r && r.stats;
  if (!s) return "";
  const parts = [];
  if (s.saves) parts.push(`${icon("bookmark", "sm")}${s.saves} save${s.saves === 1 ? "" : "s"}`);
  if (s.makeAgainPct != null) parts.push(`${s.makeAgainPct}% would make again`);
  else if (long && s.makeAgainAnswers) parts.push(`${s.makeAgainAnswers} cook${s.makeAgainAnswers === 1 ? "" : "s"} answered "make again?" so far`);
  if (!parts.length) return "";
  const title = s.makeAgainPct != null ? `${s.makeAgainYes} of ${s.makeAgainAnswers} cooks would make it again` : "People who saved it to their cookbook";
  return `<span class="recipe-social" title="${title}">${parts.join(" · ")}</span>`;
}

/* The sign on a recipe someone added. Catalog recipes get nothing. */
function communityBadge(r, { long = false } = {}) {
  const c = r && r.community;
  if (!c) return "";
  let text;
  let cls;
  let note = "";
  if (c.mine) {
    const shareState = !c.shared ? "private"
      : c.public ? "shared"
      : c.hidden ? "hidden after reports"
      : "not shared";
    text = `Your recipe · ${shareState}`;
    cls = c.public ? "tested" : c.shared ? "untested" : "mine";
    if (long) {
      if (c.public) note = `<p class="muted small-text">Everyone can get it in their picks and search, marked "Added by community". Your name isn't shown.</p>`;
      else if (c.hidden) note = `<div class="notice warn">Other cooks reported this recipe, so it's hidden from the community while we take a look.</div>`;
      else if (c.shared && c.reviewNote) {
        const dup = c.duplicateOf && recipeById(c.duplicateOf);
        note = `<div class="notice warn">${escapeHtml(c.reviewNote)}${dup ? ` <button class="link" onclick="openRecipe('${c.duplicateOf}')">Open ${escapeHtml(dup.name)}</button>` : ""}</div>`;
      }
    }
  } else {
    text = "Added by community";
    cls = "tested";
    if (long) note = `<p class="muted small-text">Shared by someone in the FridgeFit community and checked by AI before it went up. Check the amounts as you cook.
      <button class="link" onclick="reportRecipe('${r.id}')">Report a problem</button></p>`;
  }
  const safety = long && c.safetyNote ? `<div class="notice">${icon("alert", "sm")} ${escapeHtml(c.safetyNote)}</div>` : "";
  // Your own recipe with one of your allergens: it's yours, so it opens, but say why it's never suggested
  const mineAllergens = c.mine ? (r.allergens || []).filter((a) => (state.prefs.allergies || []).includes(a)) : [];
  if (long && mineAllergens.length) note += `<div class="notice warn">${icon("alert", "sm")} This has ${escapeHtml(mineAllergens.join(" and "))}, which ${mineAllergens.length === 1 ? "is" : "are"} in your allergies. FridgeFit won't suggest it to you or show it in your search${c.public ? ", but others can still find it" : ""}.</div>`;
  return `<span class="community-badge ${cls}">${icon(c.mine && !c.shared ? "user" : "book", "sm")}${escapeHtml(text)}</span>${note}${safety}`;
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
          <span><b>${escapeHtml(r.name)}</b><small>${communityBadge(r)} ${recipeStatsLine(r)}</small></span><span class="chev">${icon("chev")}</span></button>`;
      }).join("");
  return `
    <button class="btn primary block" onclick="startAddRecipe()">${icon("plus")}Add a recipe</button>
    ${ids.length || myRecipes.status !== "ready" ? `<h4 class="group-title">My recipes${ids.length ? ` · ${ids.length}` : ""}</h4>${list}` : ""}`;
}

/* ---- Add a recipe: pick how ---- */
function startAddRecipe() {
  state.recipeImport = { mode: null, busy: false, error: "", url: "", text: "", photos: [] };
  log("Recipe", "Cookbook: tapped Add a recipe");
  go("recipeAdd");
}

screens.recipeAdd = () => {
  const s = state.recipeImport || { mode: null, photos: [] };
  const real = BACKEND.mode === "real";
  const photos = s.photos || [];
  if (s.busy) {
    const what = { link: "Reading the recipe on that page...", text: "Pulling the recipe out of your text...", photo: `Reading the recipe in your photo${photos.length > 1 ? "s" : ""}...` }[s.reading || s.mode];
    return `<h2>Add a recipe</h2><div class="loading-card"><div class="spinner"></div><span>${what}</span></div>`;
  }
  const option = (mode, ic, title, hint, disabled) => `<button class="add-option" ${disabled ? "disabled" : ""} onclick="pickRecipeWay('${mode}')">
    <span class="option-icon">${icon(ic)}</span><span><b>${title}</b><small>${hint}</small></span><span class="chev">${icon("chev")}</span></button>`;
  const needsAI = "Needs the real AI";
  const textBox = () => `<div class="edit-fields recipe-form">
        <textarea id="recipeText" rows="8" placeholder="Paste the whole recipe page, or your own notes">${escapeHtml(s.text || "")}</textarea>
        <button class="btn primary block" onclick="importRecipeText()">Read the recipe</button></div>`;
  // Several screenshots of one recipe: pick them all at once, or add them one by one
  const photoPicker = () => `
        ${photos.length ? `<div class="photo-list small-text">${photos.map((p, n) => `<span class="chip selected">${n + 1}. ${escapeHtml(p.name)}
          <button class="link" aria-label="Remove" onclick="removeRecipePhoto(${n})">×</button></span>`).join("")}</div>` : ""}
        ${photos.length < MAX_RECIPE_PHOTOS ? `<label class="btn ghost block">${icon("camera")}${photos.length ? `Add more (${photos.length} of ${MAX_RECIPE_PHOTOS})` : "Choose screenshots or take photos"}<input type="file" accept="image/*" multiple hidden onchange="addRecipePhotos(this)"></label>` : ""}
        ${photos.length ? `<button class="btn primary block" onclick="importRecipePhotos()">Read the recipe from ${photos.length} photo${photos.length === 1 ? "" : "s"}</button>` : ""}`;
  return `
    <h2>Add a recipe</h2>
    <p class="muted">Add a recipe you love. AI turns it into clear steps, and after a quick check it's shared with the FridgeFit community (no name shown). You can keep it private instead.</p>
    ${s.error ? `<div class="notice warn">${escapeHtml(s.error)}</div>` : ""}
    ${option("link", "forward", "Paste a link", real ? "A recipe page on the web. If a site doesn't allow it (Allrecipes, Instagram, TikTok), we'll ask for its text or screenshots." : needsAI, !real)}
    ${s.mode === "link" ? `<form class="search" onsubmit="event.preventDefault(); importRecipeLink()">
        <input id="recipeLink" type="url" inputmode="url" placeholder="https://..." value="${escapeHtml(s.url || "")}">
        <button class="btn primary small" type="submit">Import</button></form>` : ""}
    ${option("text", "clipboard", "Paste the text", real ? "On the recipe page, select all and copy, then paste here. Ads and stories are fine." : needsAI, !real)}
    ${s.mode === "blocked" ? `<div class="notice blocked-link">
        <b>${escapeHtml(s.blockedNote || "That site doesn't let apps open its recipe pages.")}</b>
        No problem: <a href="${escapeHtml(s.blockedUrl)}" target="_blank" rel="noopener">open the recipe page</a>, then either paste its text or add screenshots of it below. We'll credit the original page.</div>
        <h4 class="group-title">Paste the text</h4>
        <p class="small-text muted">On the page, select all (Ctrl+A, or press and hold, then Select all on a phone), copy, and paste here.</p>
        ${textBox()}
        <h4 class="group-title">Or add screenshots</h4>
        <p class="small-text muted">Up to ${MAX_RECIPE_PHOTOS}, in order: for example one of the ingredients and one or two of the steps.</p>
        ${photoPicker()}` : ""}
    ${s.mode === "text" ? textBox() : ""}
    ${option("photo", "camera", "Photos or screenshots", real ? `A cookbook page, a recipe card, or up to ${MAX_RECIPE_PHOTOS} screenshots of one recipe.` : needsAI, !real)}
    ${s.mode === "photo" ? photoPicker() : ""}
    ${option("type", "pencil", "Type it in", "Name, ingredients and steps")}`;
};

function pickRecipeWay(mode) {
  log("Recipe", `Add a recipe → ${{ type: "Type it in", photo: "Photos or screenshots", link: "Paste a link", text: "Paste the text" }[mode]}`);
  if (mode === "type") return openRecipeForm({ origin: "typed" });
  // Picking another way starts fresh: no credit to a link that wasn't used
  state.recipeImport = { ...state.recipeImport, mode, error: "", blockedUrl: null };
  render();
  if (mode === "link") document.getElementById("recipeLink")?.focus();
  if (mode === "text") document.getElementById("recipeText")?.focus();
}

// Several photos can be picked at once or one at a time; each is shrunk before it's sent
async function addRecipePhotos(input) {
  const files = [...(input.files || [])];
  const s = state.recipeImport;
  s.photos ||= [];
  s.error = "";
  for (const file of files) {
    if (s.photos.length >= MAX_RECIPE_PHOTOS) { s.error = `Up to ${MAX_RECIPE_PHOTOS} photos per recipe.`; break; }
    if (!/^image\//.test(file.type)) { s.error = `${file.name} isn't a photo.`; continue; }
    const img = await resizeImage(file);
    s.photos.push({ name: file.name || `Photo ${s.photos.length + 1}`, mediaType: img.mediaType, data: img.data });
  }
  render();
}

function removeRecipePhoto(n) {
  state.recipeImport.photos.splice(n, 1);
  render();
}

async function importRecipePhotos() {
  const photos = state.recipeImport.photos || [];
  if (!photos.length) return;
  await runRecipeImport({ images: photos.map((p) => ({ mediaType: p.mediaType, data: p.data })), sourceUrl: state.recipeImport.blockedUrl || null }, "photo");
}

async function importRecipeText() {
  const text = (document.getElementById("recipeText")?.value || "").trim();
  state.recipeImport.text = text;
  if (text.length < 40) { state.recipeImport.error = "Paste the whole recipe: its ingredients and steps."; return render(); }
  await runRecipeImport({ text, sourceUrl: state.recipeImport.blockedUrl || null }, "text");
}

async function importRecipeLink() {
  const url = (document.getElementById("recipeLink")?.value || "").trim();
  if (!/^https?:\/\//i.test(url)) { state.recipeImport.url = url; state.recipeImport.error = "Paste the full link, starting with https://"; return render(); }
  state.recipeImport.url = url;
  state.recipeImport.blockedUrl = null;
  await runRecipeImport({ url }, "link");
}

async function runRecipeImport(body, mode) {
  const screen = state.recipeImport.mode === "blocked" ? "blocked" : mode;      // stay on the blocked-link screen if that's where they are
  state.recipeImport = { ...state.recipeImport, mode: screen, reading: mode, busy: true, error: "" };
  render();
  const started = Date.now();
  const what = { photo: `${(body.images || []).length} photo(s)`, text: "pasted text", link: "a link" }[mode];
  try {
    // With the usual ranking context, so recipes it finds already in FridgeFit come back with "For you"
    const res = await apiFetch("/api/recipe-import", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...rankContext([]), ...body }) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw Object.assign(new Error(data.error || `HTTP ${res.status}`), { pasteInstead: !!data.pasteInstead });
    log("AI", `Imported a recipe from ${what} in ${((Date.now() - started) / 1000).toFixed(1)}s (${data.model}): "${data.draft.name}", ${data.draft.ingredients.length} ingredients, ${data.draft.steps.length} steps. Opened for checking before saving.`);
    state.recipeImport.busy = false;
    rememberRecipes(data.recipes);
    if ((data.similar || []).length) log("Recipe", `Looks like recipes already in FridgeFit: ${data.similar.map((x) => `"${x.name}"`).join(", ")}`);
    openRecipeForm({ ...data.draft, similar: data.similar || [] });
  } catch (error) {
    log("AI", `Recipe import from ${what} failed: ${error.message}`);
    // The site won't let apps read the page (or there's no recipe text in it): switch to pasting its text,
    // with a link to open the page and the link kept as the credit
    if (mode === "link" && error.pasteInstead) {
      log("Recipe", "Link couldn't be read: offered Paste the text or screenshots");
      state.recipeImport = { ...state.recipeImport, busy: false, mode: "blocked", error: "", blockedUrl: body.url, blockedNote: error.message, text: "", photos: [] };
      render();
      return;
    }
    // A site that won't open its page: the other ways usually work, so point there
    const hint = mode === "link" && !/screenshot/i.test(error.message) ? " You can also paste the recipe's text or add screenshots." : "";
    if (screen === "blocked") { state.recipeImport = { ...state.recipeImport, busy: false, error: error.message }; return render(); }
    state.recipeImport = { ...state.recipeImport, busy: false, error: error.message + hint };
    render();
  }
}

/* ---- The form: new, imported (filled in by the AI) or editing one of yours ---- */
const lineFor = (i) => (!i.qty || i.qty === "to taste" ? (i.qty === "to taste" ? `${i.name}, to taste` : i.name) : `${i.qty} ${i.name}`);
const canShare = () => !(BACKEND.user && BACKEND.user.demo);

function openRecipeForm(d, id = null) {
  state.recipeDraft = {
    id, origin: d.origin || "typed", sourceUrl: d.sourceUrl || null, imageUrl: d.imageUrl || d.image || null, allergens: d.allergens || [],
    name: d.name || "", cuisine: d.cuisine || "", minutes: d.minutes || "", difficulty: d.difficulty || "", servings: d.servings || "",
    ingredients: (d.ingredients || []).map(lineFor).join("\n"), steps: (d.steps || []).join("\n"),
    // New recipes are shared by default (after the AI check); an edit keeps what the person chose
    shared: id ? !!d.shared : canShare(), error: "", saving: false,
    similar: (d.similar || []).filter((x) => recipeById(x.id)),
  };
  go("recipeForm");
}

/* "Already in FridgeFit?" on the form: the recipes that look like the same dish, as cards to open or save.
   Saving yours anyway is fine; the AI check decides whether it can be shared. */
function similarBox(d) {
  const list = (d.similar || []).filter((x) => recipeById(x.id));
  if (!list.length || d.id) return "";
  return `<div class="similar-box">
    <b>This looks like ${list.length === 1 ? "a recipe" : "recipes"} already in FridgeFit</b>
    <p class="small-text muted">Save ${list.length === 1 ? "it" : "one"} to your cookbook instead, or keep going if yours is different.</p>
    ${list.map((x) => {
      const r = recipeById(x.id);
      const saved = state.saved.includes(x.id);
      return `<div class="similar-row">${recipeThumb(r, "saved-emoji")}
        <span class="similar-text"><b>${escapeHtml(r.name)}</b><small>${[ratingLine(r), recipeStatsLine(r)].filter(Boolean).join(" · ") || `${r.minutes} min`}</small></span>
        <span class="similar-actions"><button class="btn ghost small" onclick="openRecipe('${x.id}')">Open</button>
        <button class="btn ${saved ? "soft" : "primary"} small" onclick="saveSimilarInstead('${x.id}')" ${saved ? "disabled" : ""}>${saved ? "Saved" : "Save this one"}</button></span></div>`;
    }).join("")}
  </div>`;
}

function saveSimilarInstead(id) {
  syncRecipeDraft();
  if (!state.saved.includes(id)) state.saved.push(id);
  log("Recipe", `Saved "${recipeById(id).name}" to the cookbook instead of adding a copy`);
  toast(`Saved "${recipeById(id).name}" to your cookbook.`);
  render();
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
  const from = { photo: "your photos", link: "your link", text: "the text you pasted" }[d.origin];
  return `
    <h2>${d.id ? "Edit your recipe" : d.origin === "typed" ? "Your recipe" : "Check the recipe"}</h2>
    ${from && !d.id ? `<div class="notice">AI copied this from ${from} and turned it into clear steps. Check it before saving, especially the amounts.</div>` : ""}
    ${d.sourceUrl ? `<p class="muted small-text">From <a href="${escapeHtml(d.sourceUrl)}" target="_blank" rel="noopener">${escapeHtml(new URL(d.sourceUrl).hostname)}</a></p>` : ""}
    ${d.imageUrl ? `<div class="recipe-hero photo form-photo" style="background-image:url('${escapeHtml(d.imageUrl)}')" role="img" aria-label="Recipe photo"></div>
      <p class="small-text muted">The photo from the recipe page. <button class="link" onclick="syncRecipeDraft(); state.recipeDraft.imageUrl = null; render()">Remove photo</button></p>`
      : d.origin === "link" && d.sourceUrl ? `<p class="small-text muted">${d.photoNote ? `${escapeHtml(d.photoNote)} ` : ""}<button class="link" onclick="fetchRecipePhoto()" ${d.photoBusy ? "disabled" : ""}>${d.photoBusy ? "Getting the photo..." : "Get the photo from the recipe page"}</button></p>` : ""}
    ${d.error ? `<div class="notice warn">${escapeHtml(d.error)}</div>` : ""}
    ${similarBox(d)}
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
      ${canShare() ? `<label class="check-row share-row"><input type="checkbox" id="rf-shared" ${d.shared ? "checked" : ""} onchange="syncRecipeDraft(); state.recipeDraft.shared = this.checked; render()">
        <span><b>Share with the FridgeFit community</b><small>After a quick AI check (a complete, safe recipe that isn't already here), others can get it in their picks and search, marked "Added by community". Your name isn't shown.</small></span></label>`
        : `<p class="muted small-text">Demo accounts keep their recipes private. Sign in with your own account to share.</p>`}
    </div>
    <button class="btn primary block" onclick="saveMyRecipe()" ${d.saving ? "disabled" : ""}>${d.saving ? (d.shared ? "Checking and saving..." : "Saving...") : d.shared ? "Save and share" : "Save recipe"}</button>
    ${d.id ? `<button class="btn ghost block danger-text" onclick="deleteMyRecipe('${d.id}')">Delete recipe</button>` : ""}`;
};

/* A link recipe with no photo (saved before imports kept photos, or the photo was removed):
   read the recipe page again for its photo. It's kept once the person saves. */
async function fetchRecipePhoto() {
  syncRecipeDraft();
  const d = state.recipeDraft;
  d.photoBusy = true; d.photoNote = ""; render();
  try {
    const res = await apiFetch("/api/recipe-photo", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ url: d.sourceUrl }) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    d.imageUrl = data.imageUrl;
    log("Recipe", `Got the photo from the recipe page for "${d.name.trim()}" (kept when saved)`);
  } catch (error) {
    d.photoNote = error.message;
    log("Recipe", `Couldn't get the photo from the recipe page: ${error.message}`);
  }
  if (state.recipeDraft === d) { d.photoBusy = false; render(); }
}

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
        ingredients: lines(d.ingredients), steps: lines(d.steps), allergens: d.allergens, origin: d.origin, sourceUrl: d.sourceUrl, imageUrl: d.imageUrl, shared: d.shared,
      } }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    rememberRecipes(data.recipes);
    if (!myRecipes.ids.includes(data.id)) myRecipes.ids.unshift(data.id);
    if (myRecipes.status !== "ready") myRecipes.status = "ready";
    const review = data.review || {};
    const how = d.origin === "typed" ? "typed in" : d.origin === "text" ? "from pasted text" : `imported from a ${d.origin}`;
    const shared = !d.shared || data.sharedBlocked ? "private"
      : review.status === "ok" ? `shared with the community${review.safetyNote ? `, with a safety note: "${review.safetyNote}"` : ""}`
      : `not shared, AI check ${review.status}: "${review.note || ""}"`;
    log("Recipe", `${d.id ? "Updated" : "Added"} your recipe "${d.name.trim()}" (${how}, ${shared})`);
    if (data.sharedBlocked) toast("Demo accounts can't share recipes. Saved as private.");
    else if (d.shared && review.status === "ok") toast("Saved and shared with the community.");
    else if (d.shared && review.duplicateOf) {
      // Already in FridgeFit: save that one for them, so it's in their cookbook either way
      if (!state.saved.includes(review.duplicateOf.id)) state.saved.push(review.duplicateOf.id);
      log("Recipe", `AI check: same dish as "${review.duplicateOf.name}", saved that one to the cookbook`);
      toast(`"${review.duplicateOf.name}" is already in FridgeFit, so we saved it to your cookbook. Yours stays private.`);
    } else if (d.shared) toast("Saved, but not shared yet. See the note on the recipe.");
    else toast("Saved.");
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

/* ---- Report a community recipe (3 reports from different people hide it until an admin looks) ---- */
async function reportRecipe(id) {
  const r = recipeById(id);
  const reason = prompt(`What's wrong with "${r ? r.name : "this recipe"}"? For example: unsafe, steps missing, offensive.`);
  if (reason === null) return;
  try {
    const res = await apiFetch("/api/recipe-report", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id, reason }) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    log("Feedback", `Reported the community recipe "${r ? r.name : id}"${reason ? `: "${reason}"` : ""}`);
    toast("Thanks. We'll take a look.");
  } catch (error) {
    toast(error.message);
  }
}

/* ---- Admin: community recipes, how the AI check went, reports, hide or show ---- */
const COMMUNITY_ADMIN = { list: null, error: "", busy: false, loading: false };

async function loadCommunityAdmin(body = null) {
  COMMUNITY_ADMIN.loading = true;
  try {
    const res = await apiFetch("/api/admin/community", body ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {});
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    Object.assign(COMMUNITY_ADMIN, { list: data.recipes, error: "" });
  } catch (error) {
    COMMUNITY_ADMIN.error = error.message;
  }
  COMMUNITY_ADMIN.loading = false;
  COMMUNITY_ADMIN.busy = false;
  if (state.screen === "admin") render();
}

function setCommunityHidden(id, hidden) {
  COMMUNITY_ADMIN.busy = true;
  render();
  loadCommunityAdmin({ id, hidden });
}

function communityAdminCard() {
  if (COMMUNITY_ADMIN.list == null && !COMMUNITY_ADMIN.error && !COMMUNITY_ADMIN.loading) loadCommunityAdmin();
  const L = COMMUNITY_ADMIN.list || [];
  const label = (r) => r.hidden ? "Hidden" : r.public ? "Public" : r.review === "rejected" ? "Rejected by AI check" : "Not checked yet";
  return `
    <h3 class="section-label">Community recipes</h3>
    ${COMMUNITY_ADMIN.error ? `<div class="notice warn">${escapeHtml(COMMUNITY_ADMIN.error)}</div>`
      : COMMUNITY_ADMIN.list == null ? `<div class="loading-card small"><div class="spinner"></div><span>Loading...</span></div>`
      : !L.length ? `<div class="notice">No one has shared a recipe yet.</div>`
      : L.map((r) => `<div class="admin-row">
          <div><b>${escapeHtml(r.name)}</b>
            <small class="muted">${label(r)} · ${r.saves} save${r.saves === 1 ? "" : "s"}${r.reports.length ? ` · ${r.reports.length} report${r.reports.length === 1 ? "" : "s"}: ${escapeHtml(r.reports.join("; "))}` : ""}${r.reviewNote ? ` · ${escapeHtml(r.reviewNote)}` : ""}${r.safetyNote ? ` · Safety note: ${escapeHtml(r.safetyNote)}` : ""}</small></div>
          ${r.review === "ok" ? `<button class="btn ${r.hidden ? "primary" : "ghost"} small" onclick="setCommunityHidden('${r.id}', ${!r.hidden})" ${COMMUNITY_ADMIN.busy ? "disabled" : ""}>${r.hidden ? "Show" : "Hide"}</button>` : ""}
        </div>`).join("")}`;
}
