/* Some catalog recipes (TheMealDB) have a story where the method should be: "If you order kumpir in Turkey,
   the standard filling is...". Cooking from that is useless, so before recipes are used:
   - leading and trailing steps that aren't instructions are dropped (a chatty intro or sign-off), and
   - a recipe whose steps still mostly aren't instructions is left out of suggestions.
   An instruction starts with a cooking verb ("Bake the potatoes"), or uses one without reading like a story. */

const VERB = "add|allow|arrange|assemble|bake|baste|beat|blanch|blend|boil|braise|bring|broil|brown|brush|chill|chop|coat|combine|cook|cool|core|cover|crack|cream|crumble|crush|cube|cut|debone|deglaze|dice|discard|dissolve|divide|drain|dress|drizzle|dust|empty|fill|finish|flatten|flip|fold|fry|garnish|glaze|grate|grease|grill|grind|halve|heat|keep|knead|ladle|layer|leave|let|line|make|marinate|mash|measure|melt|microwave|mince|mix|oil|pat|peel|pick|pierce|pinch|place|poach|pound|pour|preheat|prepare|press|prick|pulse|puree|purée|put|quarter|reduce|refrigerate|reheat|remove|repeat|rest|return|rinse|roast|roll|rub|saute|sauté|scatter|scoop|score|scrape|sear|season|separate|serve|set|shake|shape|shred|sieve|sift|simmer|skewer|skim|slice|soak|spoon|spread|sprinkle|squeeze|steam|stir|strain|stuff|take|taste|thicken|tip|toast|top|toss|transfer|trim|turn|unroll|wash|whip|whisk|wipe|wrap|zest";
const STARTS_WITH_VERB = new RegExp(`^\\W*(?:(?:then|now|next|first|finally|meanwhile|once|when|while|after|to serve|in a|in the|on a|using)\\b[^.]{0,40}?)?\\b(?:${VERB})\\b`, "i");
const HAS_VERB = new RegExp(`\\b(?:${VERB})(?:s|es|ed|ing)?\\b`, "i");
const STORY = /^\W*(if you|you can|you could|you'll|you will|i |i'm|i've|my |we |our |there's|there is|there are|this is|this dish|this recipe|it's|it is|in (turkey|italy|india|france|spain|greece|mexico|japan|china)|traditionally|legend|back when|growing up)/i;

export function isInstruction(step) {
  const text = String(step || "").trim();
  if (!text) return false;
  if (STARTS_WITH_VERB.test(text)) return true;
  return HAS_VERB.test(text) && !STORY.test(text);
}

/* The recipe with its story steps trimmed, or null if it isn't cookable from its steps */
export function cleanRecipeSteps(recipe) {
  const steps = (recipe.steps || []).map((s) => String(s).trim()).filter(Boolean);
  let a = 0, b = steps.length;
  while (a < b && !isInstruction(steps[a])) a++;
  while (b > a && !isInstruction(steps[b - 1])) b--;
  const kept = steps.slice(a, b);
  const real = kept.filter(isInstruction).length;
  if (kept.length < 2 || real / kept.length < 0.6) return null;
  return kept.length === steps.length ? recipe : { ...recipe, steps: kept };
}
