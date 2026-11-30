/*
 * FridgeFit: keeping recipe steps honest after an ingredient is left out or swapped.
 *
 *   mentions(text, name)            does this step talk about this ingredient?
 *   stepsUsing(steps, changes)      which steps still use an ingredient the person doesn't have
 *   removeIngredient(steps, name)   code-only rewrite: take the ingredient out of every step,
 *                                   and drop steps that were only about it
 *
 * The AI rewrites the recipe when it can (server.js → /api/recalibrate). These rules check its
 * answer, and are the fallback when the AI is off or fails, so a step never says "(left out)".
 *
 * A plain script, like lib/food.js: window.FFRecalibrate in the browser, globalThis.FFRecalibrate on
 * the server and in tests. Needs FFFood loaded first.
 */
(function () {
  const root = typeof window !== "undefined" ? window : globalThis;
  const esc = (t) => String(t).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

  // "Cherry tomatoes" → ["cherry tomatoes", "tomato"]: the full name, then its standard name's last word
  function terms(name) {
    const full = String(name || "").toLowerCase().replace(/[^a-z\s'-]/g, " ").replace(/\s+/g, " ").trim();
    const std = root.FFFood ? root.FFFood.standardName(name) : full;
    const head = String(std || full).split(" ").pop();
    return [...new Set([full, head].filter((t) => t && t.length > 2))];
  }

  // A word or phrase, with plural forms ("tomato" also finds "tomatoes")
  function termRe(term, flags = "i") {
    const words = term.split(" ").map(esc);
    const last = words.pop().replace(/(ies)$/, "(?:y|ies)").replace(/(?<!s)(es|s)$/, "");
    return new RegExp(`\\b${[...words, `${last}(?:s|es)?`].join("\\s+")}\\b`, flags);
  }

  function mentions(text, name) {
    return terms(name).some((t) => termRe(t).test(String(text || "")));
  }

  /* changes: [{ ingredient, change: "left out" | "swapped", useInstead }]
     A step is wrong if it names something left out, or the original of a swap. A swap that keeps
     the same head word ("canned tomatoes" for "cherry tomatoes") is only checked on the full name. */
  function stepsUsing(steps, changes) {
    const out = [];
    (steps || []).forEach((step, index) => {
      for (const c of changes || []) {
        if (!c || !c.ingredient) continue;
        let check = terms(c.ingredient);
        if (c.change === "swapped" && c.useInstead) {
          const keep = terms(c.useInstead);
          check = check.filter((t) => !keep.some((k) => k === t || termRe(t).test(k)));
        }
        if (check.some((t) => termRe(t).test(step))) out.push({ index, step, ingredient: c.ingredient });
      }
    });
    return out;
  }

  // Words that start an action, so "the tomatoes and cook 2 minutes" isn't mistaken for a list of foods
  const VERBS = "add|cook|stir|simmer|serve|season|mix|toss|bake|fry|saute|sauté|heat|pour|sprinkle|top|garnish|whisk|beat|chop|slice|dice|mince|place|put|let|remove|return|transfer|drain|bring|reduce|combine|fold|spread|layer|roll|roast|grill|boil|blend|puree|purée|squeeze|drizzle|cover|set|leave|keep|turn|flip|cut|peel|wash|rinse|pat|rub|marinate|coat|dip|melt|crack|crumble|scatter|grate|tear|arrange|divide|finish|enjoy|wait|rest|cool|chill|warm|mash|scoop|spoon|brush|fill|shape|sear|brown|steam|microwave|preheat|line|grease|taste|adjust|plate|slide";
  const isVerb = new RegExp(`^(?:${VERBS})\\b`, "i");
  const DET = "(?:the\\s+|some\\s+|a\\s+|an\\s+|your\\s+)?";

  // One sentence without the ingredient, or "" if it can't be said without it
  function cleanSentence(sentence, ts) {
    const any = (s) => ts.some((t) => termRe(t).test(s));
    if (!any(sentence)) return sentence;
    let s = sentence;
    for (const t of ts) {
      const w = termRe(t).source.replace(/^\\b|\\b$/g, "");
      const adj = `(?:(?!(?:${VERBS})\\b)[a-z-]+\\s+)?`;
      // "..., the X" or "... and the X" at the end or middle of a list of foods
      s = s.replace(new RegExp(`(?:\\s*,\\s*(?:and\\s+|or\\s+)?|\\s+(?:and|or|plus)\\s+)${DET}${adj}${w}\\b(?=\\s*(?:,|[.!?]|$|\\s+(?:and|or)\\s+(?!(?:${VERBS})\\b)))`, "gi"), "");
      // "the X and the Y" / "the X, the Y": first item of a list, when what follows is another food
      s = s.replace(new RegExp(`\\b${DET}${adj}${w}\\b(?:\\s*,\\s*|\\s+(?:and|or)\\s+)(?=${DET}(?!(?:${VERBS}|and|or)\\b)[a-z])`, "gi"), "");
    }
    if (any(s)) {
      // A whole clause about it: "Pour in the eggs, sprinkle the feta, and cook" → drop "sprinkle the feta"
      const parts = s.split(/(\s*,\s*(?:and\s+)?|\s*;\s*)/);
      const clauses = [];
      for (let i = 0; i < parts.length; i += 2) clauses.push({ text: parts[i], sep: parts[i + 1] || "" });
      const kept = clauses.map((c, i) => ({ ...c, i })).filter((c) => !(any(c.text) && c.i > 0 && isVerb.test(c.text.trim())));
      if (kept.length < clauses.length && kept.length) {
        // join each kept clause with the separator that came just before the next one (", and " stays ", and ")
        s = kept.map((c, k) => (k < kept.length - 1 ? c.text + (clauses[kept[k + 1].i - 1].sep || ", ") : c.text)).join("");
        if ((s.match(/,/g) || []).length === 1) s = s.replace(/,\s+and\s+/, " and ");
      }
    }
    return any(s) ? "" : s;
  }

  /* Take an ingredient out of the steps. Lists lose the item ("the eggs, feta and spinach" → "the eggs
     and spinach"), a clause about it goes ("sprinkle the feta"), and a sentence that's still about it
     ("Add the tomatoes and cook 2 minutes") is dropped. A step with nothing left is dropped. */
  function removeIngredient(steps, name) {
    const ts = terms(name);
    return (steps || []).map((step) => {
      const sentences = String(step).match(/[^.!?]+[.!?]*\s*/g) || [String(step)];
      return sentences.map((sentence) => cleanSentence(sentence, ts)).join("")
        .replace(/\s+,/g, ",").replace(/,\s*([.!?])/g, "$1").replace(/\s{2,}/g, " ").replace(/^\s*(and|or)\s+/i, "")
        .trim().replace(/^[a-z]/, (c) => c.toUpperCase());
    }).filter((s) => /[a-z]/i.test(s));
  }

  root.FFRecalibrate = { terms, mentions, stepsUsing, removeIngredient };
})();
