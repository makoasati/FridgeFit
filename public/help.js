/* ======================== HOW FRIDGEFIT WORKS ========================
   A plain guide to using the app, opened from the account menu (and from the welcome screen).
   Kept in its own file so it's easy to update as features change. */

function openHelp(from) {
  state.helpBack = from || state.screen || "home";
  go("help");
}

screens.help = () => {
  const forward = typeof FORWARD !== "undefined" && FORWARD.available && FORWARD.address;
  const outlook = typeof OUTLOOK !== "undefined" && OUTLOOK.configured;
  const limit = (typeof ACCOUNT !== "undefined" && ACCOUNT.usage && ACCOUNT.usage.limit) || 40;
  const step = (title, body) => `<details class="howto"><summary>${title}</summary>${body}</details>`;
  return `
    <h2>How FridgeFit works</h2>
    <p class="muted">FridgeFit keeps a list of the food you have, estimates how long each item stays good, and suggests recipes that use up what's closest to going off.</p>

    ${step("1. Tell us your tastes", `
      <ol>
        <li>Pick cuisines you like, foods you don't, any <b>allergies</b> and <b>dietary needs</b> (vegetarian, vegan, halal, kosher, gluten-free and more), your cooking skill, how much time you have, your budget, and US or metric measurements.</li>
        <li>Answer Yes or No to a few example dishes. This gives FridgeFit a starting picture of your taste.</li>
        <li>Change any of it later: account (👤) → <b>Tastes and allergies</b>. Recipes with your allergens are never suggested.</li>
      </ol>`)}

    ${step("2. Add your groceries", `
      <p>Choose whichever is easiest. You always review the list before it's saved.</p>
      <ol>
        <li><b>Add a receipt</b>: a photo of a paper receipt, a screenshot of an order email or app, or paste the receipt text.</li>
        <li><b>Snap your fridge</b>: a photo of your open fridge or pantry shelf. FridgeFit lists what it can see.</li>
        ${forward ? `<li><b>Forward receipt emails</b> to <code>${escapeHtml(FORWARD.address)}</code> (see below).</li>` : ""}
        ${outlook ? `<li><b>Connect Outlook</b>: FridgeFit reads only grocery receipts and orders from the last 3 weeks, read-only.</li>` : ""}
        <li><b>Type them in</b>: add or fix any item by hand.</li>
      </ol>
      <p class="small-text muted">Photos and email text are read by AI and not stored. Only the food list you confirm is saved.</p>`)}

    ${forward ? step("Grocery receipts by email", `
      <ol>
        <li>Forward any grocery receipt or order confirmation to <code>${escapeHtml(FORWARD.address)}</code>
          <button class="btn ghost small" onclick="copyText(FORWARD.address, 'Address copied.')">Copy</button></li>
        <li>Send it from the email you signed in with. To forward from another address, add it under <b>Add groceries → Forward receipts by email</b> and confirm it with the code shown there.</li>
        <li>In FridgeFit, open <b>Add groceries → Forward receipts by email</b> and tap <b>Check for forwarded receipts</b>. Review the items and save.</li>
        <li>Want it automatic? Set up a Gmail filter or an Outlook rule that forwards emails from your grocery stores. Step-by-step help is on that screen.</li>
      </ol>
      <p class="small-text muted">Each email is read once. Forwarding the same receipt twice won't add it twice.</p>`) : ""}

    ${step("3. Check freshness", `
      <ol>
        <li>Every item gets an estimate like "good for about 3 to 5 days", counted from when you bought it.</li>
        <li>Items near the end of their range move to the top, and FridgeFit asks about risky foods (meat, fish, dairy, leftovers): "Does it still look and smell fresh?"</li>
        <li>Mark items <b>used</b>, <b>went bad</b> or <b>removed</b> in Kitchen. Your answers make future estimates better.</li>
      </ol>
      <p class="small-text muted">Estimates aren't guarantees. Always check food and labels before eating.</p>`)}

    ${step("4. Cook today's picks", `
      <ol>
        <li><b>Today</b> shows 3 recipes for the time of day (breakfast in the morning, lunch at midday, dinner in the evening) that use your food that's going off first, fit your time and skip your allergies.</li>
        <li>Missing something? Tap <b>Swap</b> for a substitute, or <b>Not quite right?</b> to see a different recipe and tell us why.</li>
        <li>Search any recipe or ingredient, filter with the chips (15 min, Vegetarian and more), and save recipes to your cookbook.</li>
        <li>Need to buy something? On a recipe, tap <b>Add missing to shopping list</b>, or type items on the <b>List</b> tab. Tick things off in the store, then tap <b>Put bought items in the Kitchen</b> so FridgeFit can cook with them.</li>
        <li>Tap <b>Done</b> when you've cooked it. The ingredients you used come off your Kitchen list.</li>
      </ol>`)}

    ${step("5. Rate it, and FridgeFit learns", `
      <ol>
        <li>Rate each meal and add a note if you like.</li>
        <li>The next day, FridgeFit asks a quick follow-up: how it turned out, and whether the food it estimated was still good. You'll also get a short email with one-tap ratings (turn it off on the Account page).</li>
        <li>Your ratings, swaps, saved and rejected recipes and freshness answers shape what's suggested next: more of what you liked, less of what you didn't.</li>
        <li>See meals cooked and food saved under account (👤) → <b>Your progress</b>.</li>
      </ol>`)}

    ${step("Limits, privacy and your data", `
      <ul>
        <li>Each person gets ${limit} AI requests a day (reading receipts and photos, picking recipes, swaps). Browsing and cooking don't count.</li>
        <li>Delete everything at any time: account (👤) → <b>Delete my account</b>.</li>
        <li>Read the <a href="/privacy.html">Privacy policy</a> and <a href="/terms.html">Terms</a>.</li>
      </ul>`)}

    <button class="btn primary block" onclick="go(state.helpBack || 'home')">Done</button>`;
};
