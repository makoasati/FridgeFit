/* ======================== SHOPPING LIST ========================
   Things to buy: added from a recipe ("Add missing to list") or typed in, grouped by aisle,
   checked off in the store. Checked items can go straight into the Kitchen with an estimated
   freshness range, so what you buy becomes what FridgeFit cooks with.
   Saved with the account (PUT /api/shopping) by the same autosave as groceries (account.js).
   Built so a "Shop on Instacart" button can be added later: each item already has a name and amount. */

const AISLES = ["Produce", "Meat & fish", "Dairy & eggs", "Bakery", "Frozen", "Pantry", "Other"];
const AISLE_WORDS = [
  ["Meat & fish", /\b(chicken|beef|steak|pork|lamb|mince|bacon|ham|sausages?|chorizo|turkey|duck|veal|fish|salmon|tuna|cod|haddock|prawns?|shrimps?|crab|lobster|mussels?|clams?|scallops?|squid|anchov(y|ies)|sardines?|mackerel)\b/i],
  ["Dairy & eggs", /\b(milk|cream|butter|cheese|cheddar|mozzarella|parmesan|feta|ricotta|halloumi|paneer|yog(h)?urt|eggs?|cr[eè]me fra[iî]che|buttermilk|ghee)\b/i],
  ["Bakery", /\b(bread|baguette|ciabatta|brioche|buns?|rolls?|tortillas?|pitta|pita|naan|wraps?|bagels?|croissants?|sourdough)\b/i],
  ["Frozen", /\b(frozen|ice cream|peas \(frozen\))\b/i],
  ["Produce", /\b(lettuce|spinach|kale|rocket|arugula|cabbage|broccoli|cauliflower|carrots?|celery|cucumbers?|courgettes?|zucchini|aubergines?|eggplants?|peppers?|chil(l)?i(es)?|tomato(es)?|potato(es)?|sweet potato(es)?|onions?|shallots?|leeks?|garlic|ginger|mushrooms?|avocados?|lemons?|limes?|oranges?|apples?|pears?|bananas?|berries|strawberr(y|ies)|blueberr(y|ies)|raspberr(y|ies)|grapes?|mango(es)?|pineapple|herbs?|basil|parsley|cilantro|coriander leaves|mint|dill|thyme|rosemary|spring onions?|scallions?|beans? sprouts?|green beans|asparagus|corn on the cob|squash|pumpkin|beetroots?|beets?|radish(es)?|fennel)\b/i],
];

function aisleFor(name) {
  const text = String(name || "");
  if (/\bfrozen\b/i.test(text)) return "Frozen";
  // Baking and snacks before dairy, so "milk chocolate" isn't filed with the milk
  if (/\b(chocolate|cocoa|caramel|marshmallows?|sprinkles|biscuits?|cookies|crackers|crisps|chips|sweets|candy|mars bars?|sugar|flour|baking|yeast|syrup|honey|jam)\b/i.test(text)) return "Pantry";
  for (const [aisle, re] of AISLE_WORDS) if (re.test(text)) return aisle;
  if (FFFood.isPantryStaple(text)) return "Pantry";
  return "Other";
}

/* The same thing to buy: same food, and one name contains the other ("butter" / "salted butter",
   "lemon" / "lemons"). "Chicken thighs" and "chicken breast" stay separate; so do milk and milk chocolate. */
function sameShopItem(a, b) {
  const x = String(a || "").toLowerCase().trim(), y = String(b || "").toLowerCase().trim();
  if (x === y) return true;
  if (FFFood.standardName(x) !== FFFood.standardName(y)) return false;
  const base = (s) => s.replace(/(es|s)/g, "");
  return base(x).includes(base(y)) || base(y).includes(base(x));
}

const shoppingOpen = () => (state.shopping || []).filter((i) => !i.checked);

/* Add items to the list. Same food already on the list (and not yet bought): note the extra recipe
   instead of a second line. Returns how many new lines were added. */
function addToShopping(items, recipe) {
  state.shopping = state.shopping || [];
  let added = 0;
  for (const it of items) {
    const name = String(it.name || "").trim();
    if (!name) continue;
    const same = state.shopping.find((s) => !s.checked && sameShopItem(s.name, name));
    const tag = recipe ? { recipeId: recipe.id, name: recipe.name } : null;
    if (same) {
      if (tag && !(same.for || []).some((r) => r.recipeId === tag.recipeId)) {
        same.for = [...(same.for || []), tag];
        same.amount = FFUnits.addAmounts(same.amount, it.amount);   // 200 g + 300 g = 500 g
      } else if (!tag && it.amount) same.amount = FFUnits.addAmounts(same.amount, it.amount);
      continue;
    }
    state.shopping.push({
      id: `buy-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      name: name.charAt(0).toUpperCase() + name.slice(1),
      amount: it.amount || null,           // { v, u: "g" | "ml" | "count" }, shown in the person's measurements
      qty: String(it.qty || "").trim(),    // a written amount when there's no number to work with ("large piece")
      aisle: aisleFor(name),
      for: tag ? [tag] : [],
      checked: false,
      addedAt: new Date().toISOString(),
    });
    added++;
  }
  return added;
}

/* What a recipe still needs from the shop: not a pantry staple, not swapped or left out, and not
   in the kitchen (or marked Missing). */
function missingForRecipe(recipeId) {
  return currentIngredients(recipeId).filter((i) => !i.pantry && !i.leftOut && !i.swappedFrom && (i.markedMissing || !inventoryItem(i.invId)));
}

function onShoppingList(name) {
  return (state.shopping || []).some((s) => !s.checked && sameShopItem(s.name, name));
}

/* The button on the recipe page */
function shoppingButton(recipeId) {
  const need = missingForRecipe(recipeId);
  if (!need.length) return "";
  const notYet = need.filter((i) => !onShoppingList(i.name));
  if (!notYet.length) {
    return `<button class="btn soft block" onclick="go('shopping')">${icon("check")}All ${need.length} on your shopping list · View list</button>`;
  }
  return `<button class="btn ghost block" onclick="addRecipeToShopping('${recipeId}')">${icon("clipboard")}Add ${notYet.length} missing to shopping list</button>`;
}

function addRecipeToShopping(recipeId) {
  const r = recipeById(recipeId);
  const need = missingForRecipe(recipeId).filter((i) => !onShoppingList(i.name));
  // Recipe amounts become shopping amounts; spoons and pinches don't (you buy the jar)
  const n = addToShopping(need.map((i) => {
    let amount = FFUnits.shoppingAmount(i.qty);
    const vague = /\b(tsp|tbsp|teaspoons?|tablespoons?|pinch|dash|splash|to taste|garnish|sprinkl)/i.test(i.qty || "");
    // A volume only makes sense to buy for liquids; "6 cups broccoli" stays as the recipe wrote it
    const liquid = /\b(milk|cream|stock|broth|juice|water|oil|wine|vinegar|sauce|yog(h)?urt|buttermilk|syrup|coconut milk|passata|beer|soda)\b/i.test(i.name || "");
    if (amount && amount.u === "ml" && !liquid) amount = null;
    return { name: i.name, amount, qty: amount || vague ? "" : i.qty };
  }), r);
  log("Shopping", `Added ${need.map((i) => i.name).join(", ")} to the shopping list for "${r.name}"`);
  render();
  toast(n ? `Added ${n} to your shopping list.` : "Already on your shopping list.");
}

// How much, in the person's measurements: "about 1 lb", "3", "400 g", or what they wrote ("1 bunch")
function shopAmountText(i) {
  if (i.qty) return typeof showQty === "function" ? showQty(i.qty) : i.qty;
  return i.amount ? FFUnits.formatShopping(i.amount, unitSystem()) : "";
}

/* ---- The Shopping list screen ---- */
screens.shopping = () => {
  const list = state.shopping || [];
  const open = list.filter((i) => !i.checked);
  const done = list.filter((i) => i.checked);
  const row = (i) => state.shopEdit === i.id ? `
    <div class="shop-row editing">
      <div class="edit-fields">
        <label>Item<input id="shopEditName" value="${escapeHtml(i.name)}"></label>
        <label>Amount<input id="shopEditAmount" value="${escapeHtml(shopAmountText(i).replace(/^about /, ""))}" placeholder="${unitSystem() === "us" ? "e.g. 2, 1 lb, 2 cups" : "e.g. 2, 500 g, 1 l"}" onkeydown="if (event.key === 'Enter') saveShopEdit('${i.id}')"></label>
        <div class="row"><button class="btn primary small" onclick="saveShopEdit('${i.id}')">Save</button>
          <button class="btn ghost small" onclick="state.shopEdit = null; render()">Cancel</button></div>
      </div>
    </div>` : `
    <div class="shop-row ${i.checked ? "checked" : ""}">
      <button class="shop-check" role="checkbox" aria-checked="${i.checked}" aria-label="${i.checked ? "Bought" : "Not bought yet"}: ${escapeHtml(i.name)}" onclick="toggleShopping('${i.id}')">${i.checked ? icon("check") : ""}</button>
      <div class="shop-main" onclick="toggleShopping('${i.id}')">
        <div class="shop-name">${escapeHtml(i.name)}${shopAmountText(i) ? ` <span class="qty">· ${escapeHtml(shopAmountText(i))}</span>` : ""}</div>
        ${(i.for || []).length ? `<div class="shop-for">For ${escapeHtml(i.for.map((r) => r.name).join(", "))}</div>` : ""}
      </div>
      ${i.checked ? "" : `<button class="icon-btn" aria-label="Edit ${escapeHtml(i.name)}" onclick="state.shopEdit = '${i.id}'; render()">${icon("pencil")}</button>`}
      <button class="icon-btn" aria-label="Remove ${escapeHtml(i.name)}" onclick="removeShopping('${i.id}')">${icon("x")}</button>
    </div>`;
  const groups = AISLES.map((a) => {
    const items = open.filter((i) => (i.aisle || "Other") === a);
    return items.length ? `<h4 class="group-title">${a}</h4>${items.map(row).join("")}` : "";
  }).join("");
  return `
    <div class="list-head"><h2>Shopping list</h2>${typeof unitsToggle === "function" ? unitsToggle() : ""}</div>
    <p class="muted">${open.length ? `${open.length} thing${open.length === 1 ? "" : "s"} to buy.` : "Nothing to buy yet."} Tap an item when it's in your basket.</p>
    <div class="write-in shop-add">
      <input id="shopAdd" placeholder="Add an item, for example lemons" autocomplete="off" onkeydown="if (event.key === 'Enter') addShoppingTyped()">
      <button class="btn ghost small" onclick="addShoppingTyped()">Add</button>
    </div>
    ${groups || `<div class="empty-card">${icon("clipboard")}<p>Open a recipe and tap <b>Add missing to shopping list</b>, or type items above.</p></div>`}
    ${done.length ? `
      <h4 class="group-title">In your basket (${done.length})</h4>
      ${done.map(row).join("")}
      <button class="btn primary block" onclick="moveBoughtToKitchen()">${icon("fridge")}Put ${done.length} bought item${done.length === 1 ? "" : "s"} in the Kitchen</button>
      <button class="btn ghost block" onclick="clearBought()">Clear without adding to Kitchen</button>` : ""}
    ${open.length ? `<button class="btn ghost block" onclick="shareShopping()">${icon("copy")}Share or copy the list</button>` : ""}`;
};

function addShoppingTyped() {
  const input = document.getElementById("shopAdd");
  const text = (input ? input.value : "").trim();
  if (!text) return toast("Type an item first.");
  // "2 lemons, milk 1 gallon" → two items, with amounts
  const n = addToShopping(text.split(/\s*,\s*/).filter(Boolean).map((piece) => FFUnits.parseTyped(piece)), null);
  log("Shopping", `Typed into the shopping list: ${text}`);
  render();
  const again = document.getElementById("shopAdd");
  if (again) again.focus();
  if (!n) toast("Already on your list.");
}

function saveShopEdit(id) {
  const item = (state.shopping || []).find((i) => i.id === id);
  if (!item) return;
  const name = ((document.getElementById("shopEditName") || {}).value || "").trim();
  const amountText = ((document.getElementById("shopEditAmount") || {}).value || "").trim();
  if (!name) return toast("Give the item a name.");
  item.name = name.charAt(0).toUpperCase() + name.slice(1);
  item.aisle = aisleFor(name);
  const amount = amountText ? FFUnits.shoppingAmount(amountText) : null;
  // A number or a measure ("2", "1 lb", "500 g") is kept as an amount, so it converts and adds up.
  // Anything else stays as written ("1 bunch", "a big one").
  const measured = amount && (amount.u !== "count" || /^[\d.,/½¼¾⅓⅔\s-]+$/.test(amountText));
  item.amount = amount;
  item.qty = measured ? "" : amountText;
  state.shopEdit = null;
  log("Shopping", `Edited "${item.name}"${amountText ? ` (${amountText})` : ""}`);
  render();
}

function toggleShopping(id) {
  const item = (state.shopping || []).find((i) => i.id === id);
  if (!item) return;
  item.checked = !item.checked;
  render();
}

function removeShopping(id) {
  state.shopping = (state.shopping || []).filter((i) => i.id !== id);
  render();
}

function clearBought() {
  state.shopping = (state.shopping || []).filter((i) => !i.checked);
  render();
}

/* Bought items become kitchen items, with a typical fridge range for their aisle (a guess, shown
   as one, and correctable in the Kitchen like anything else). */
const BOUGHT_RANGE = {
  "Meat & fish": [1, 2], "Dairy & eggs": [7, 14], Bakery: [3, 5], Frozen: [60, 90], Other: [7, 14],
  Produce: [5, 7],
};
function boughtRange(item) {
  if (/\beggs?\b/i.test(item.name)) return [21, 35];
  if (item.aisle === "Produce" && /\b(spinach|lettuce|rocket|arugula|herbs?|basil|parsley|cilantro|mint|dill|berries|strawberr|raspberr|mushrooms?)\b/i.test(item.name)) return [3, 5];
  if (item.aisle === "Produce" && /\b(onions?|potato(es)?|garlic|carrots?|cabbage|squash|pumpkin|lemons?|limes?|apples?|oranges?)\b/i.test(item.name)) return [14, 28];
  return BOUGHT_RANGE[item.aisle] || BOUGHT_RANGE.Other;
}
const KITCHEN_CATEGORY = { Produce: "Produce", "Meat & fish": "Meat", "Dairy & eggs": "Dairy", Pantry: "Pantry" };

function moveBoughtToKitchen() {
  const bought = (state.shopping || []).filter((i) => i.checked);
  const today = localDate();
  for (const b of bought) {
    const slug = b.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "food";
    const category = KITCHEN_CATEGORY[b.aisle] || "Other";
    const base = { id: `item-${slug}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`, name: b.name, qty: shopAmountText(b).replace(/^about /, "") || "some",
      canonical: FFFood.standardName(b.name), emoji: foodIcon(b.name, category), category, purchasedOn: today, highRisk: FFFood.isHighRisk(b.name),
      confidence: "Bought from your shopping list · typical range", status: "kept", source: "shopping" };
    if (category === "Pantry") {
      state.inventory.push({ ...base, pantryItem: true, minDays: null, maxDays: null, freshness: "Pantry item, no expiry tracked", urgency: "long", pastLife: false });
      continue;
    }
    const [min, max] = boughtRange(b);
    const learned = FFFood.adjustShelfLife({ minDays: min, maxDays: max, name: b.name, highRisk: base.highRisk }, (state.learned || {}).shelfLife);
    const fresh = freshnessFor({ fridgeLifeMin: learned.minDays, fridgeLifeMax: learned.maxDays, purchaseDate: today });
    state.inventory.push({ ...base, minDays: learned.minDays, maxDays: learned.maxDays, freshnessSource: "shopping", ...fresh });
  }
  state.shopping = (state.shopping || []).filter((i) => !i.checked);
  state.tonight = null;
  state.home.stale = true;                  // new food: tonight's picks reload next time Tonight opens
  log("Shopping", `Moved ${bought.length} bought item(s) to the Kitchen: ${bought.map((b) => b.name).join(", ")}`);
  go("perishables");
  toast(`Added ${bought.length} to your Kitchen. Check the freshness ranges.`);
}

async function shareShopping() {
  const open = shoppingOpen();
  const text = AISLES.map((a) => {
    const items = open.filter((i) => (i.aisle || "Other") === a);
    return items.length ? `${a}\n${items.map((i) => `- ${i.name}${shopAmountText(i) ? ` (${shopAmountText(i)})` : ""}`).join("\n")}` : "";
  }).filter(Boolean).join("\n\n");
  const full = `Shopping list\n\n${text}`;
  try {
    if (navigator.share) { await navigator.share({ title: "Shopping list", text: full }); return; }
  } catch (e) { if (e && e.name === "AbortError") return; }
  try { await navigator.clipboard.writeText(full); toast("List copied. Paste it anywhere."); }
  catch { toast("Couldn't copy. Long-press to select the list instead."); }
}
