/*
 * FridgeFit — shared food rules, used by the browser, the server and the recipe import.
 *
 *   standardName(name)      "Organic Baby Spinach 5oz" → "spinach"; "Chicken Thighs" → "chicken"
 *   sameFood(a, b)          do two names mean the same food for recipe matching?
 *   isPantryStaple(name)    salt, oil, flour, spices… assumed on hand, never "to buy"
 *   allergensFor(name)      ["Dairy", "Gluten", …] by the rules below (conservative on purpose)
 *   allergyHits(allergy, ingredients)   does any ingredient trigger this allergy?
 *   dislikesFor(name)       ["Mushrooms", …] matching the quiz's dislike options
 *
 * Written as a plain script: in the browser it sets window.FFFood; on the server,
 * `await import("../public/lib/food.js")` runs it and the same object is on globalThis.FFFood.
 */
(function () {
  /* ----------------------------- standard names ----------------------------- */

  // Words that describe a food without changing what it is
  const FILLER = /\b(organic|fresh|freshly|large|small|medium|extra virgin|virgin|extra|big|ripe|raw|whole|warm|cold|hot|boiling|lukewarm|clear|runny|boneless|skinless|free[- ]range|grass[- ]fed|lean|low[- ]fat|reduced[- ]fat|fat[- ]free|unsalted|salted|plain|natural|pure|chopped|diced|sliced|minced|grated|shredded|crushed|ground(?= (cumin|coriander|cinnamon|ginger|nutmeg|black pepper|white pepper|pepper|cloves?|turmeric|cardamom|cardomom|allspice|mustard|paprika|cayenne|mace|fennel|star anise|chil))|finely|roughly|thinly|peeled|deseeded|seeded|trimmed|halved|quartered|cubed|cooked|uncooked|frozen|canned|tinned|dried(?! (fruit|apricot|cranberr|mango))|packed|loosely|heaped|level|good quality|quality|store[- ]bought|homemade|optional|to taste|for (garnish|serving|frying|greasing)|bunch|handful|pinch|dash|sprigs?|cloves?(?= garlic)|of)\b/g;
  const SIZE = /\b\d+(\.\d+)?\s*(oz|ounce|ounces|lb|lbs|pound|pounds|g|gram|grams|kg|ml|l|ct|count|pk|pack|pint|pints|qt|gal|gallon|dozen|doz)\b|\b\d+(\.\d+)?\b|[%()[\]{}®™*#,.!]/g;

  // Ordered: the first match wins, so specific foods come before the general ones they contain.
  const FAMILIES = [
    [/\bground (turkey)|\bturkey mince/, "ground turkey"],
    [/\bground (pork)|\bpork mince|\bminced pork/, "ground pork"],
    [/\bground (lamb)|\blamb mince|\bminced lamb/, "ground lamb"],
    [/\bground (beef|chuck)|\bbeef mince|\bminced beef|\bmince\b(?! pie)/, "ground beef"],   // plain "mince" means beef
    [/\bchicken (stock|broth)|\bchicken bouillon/, "chicken stock"],
    [/\bbeef (stock|broth)|\bbeef bouillon/, "beef stock"],
    [/\bvegetable (stock|broth)|\bveg(etable)? bouillon|\bstock cube/, "vegetable stock"],
    [/\bchicken\b|\bpoussin/, "chicken"],
    [/\bturkey\b/, "turkey"],
    [/\bbacon|\bpancetta|\blardons?\b/, "bacon"],
    [/\bsausage|\bchorizo|\bbratwurst|\bkielbasa/, "sausage"],
    [/\bham\b|\bprosciutto|\bgammon/, "ham"],
    [/\bbeef\b|\bsteak|\bsirloin|\bbrisket|\bchuck\b|\bbeef shin|\boxtail/, "beef"],
    [/\bpork\b|\bpork (chop|loin|belly|shoulder)/, "pork"],
    [/\blamb\b|\bmutton/, "lamb"],
    [/\bsalmon/, "salmon"],
    [/\btuna/, "tuna"],
    [/\bshrimp|\bprawns?\b|\bking prawn/, "shrimp"],
    [/\bcod\b|\bhaddock|\bpollock|\bwhite fish|\btilapia|\bsea bass|\bhake/, "white fish"],
    [/\bbaby spinach|\bspinach/, "spinach"],
    [/\btomato (paste|puree|purée)/, "tomato paste"],
    [/\b(chopped|crushed|canned|tinned) tomato|\btomato sauce|\bpassata/, "canned tomatoes"],
    [/\bcherry tomato|\bplum tomato|\broma tomato|\bvine tomato|\btomatoe?s?\b(?! (paste|puree|purée|sauce|ketchup))/, "tomato"],
    [/\bscallions?|\bspring onions?|\bgreen onions?/, "green onion"],
    [/\bred onions?/, "red onion"],
    [/\bshallots?/, "shallot"],
    [/\bonions?\b/, "onion"],
    [/\bgarlic/, "garlic"],
    [/\bground coriander|\bcoriander (seeds?|powder)/, "coriander"],
    // In British recipes (most of TheMealDB) plain "coriander" is the fresh herb, i.e. cilantro
    [/\bcilantro|\bcoriander\b/, "cilantro"],
    [/\bflat[- ]leaf parsley|\bparsley/, "parsley"],
    [/\bbasil/, "basil"],
    [/\bmint\b/, "mint"],
    [/\baubergines?|\begg ?plants?/, "eggplant"],
    [/\bcourgettes?|\bzucchinis?/, "zucchini"],
    [/\b(red|green|yellow|orange)? ?bell peppers?|\b(red|green|yellow) peppers?\b|\bcapsicum/, "bell pepper"],
    [/\bchil(l)?i(es)? (flakes|powder)|\bcayenne|\bpaprika/, "chili powder"],
    [/\bjalape(n|ñ)os?|\bchil(l)?i(es)?\b|\bserrano|\bscotch bonnet|\bhabanero|\bbird'?s eye/, "chili pepper"],
    [/\bmushrooms?|\bchestnut mushroom|\bshiitake|\bportobello|\bcremini/, "mushroom"],
    [/\bbroccoli|\bbroccolini|\btenderstem/, "broccoli"],
    [/\bcauliflower/, "cauliflower"],
    [/\bcarrots?/, "carrot"],
    [/\bcucumbers?/, "cucumber"],
    [/\bsweet potato/, "sweet potato"],
    [/\bpotato(es)?|\bmaris piper|\byukon/, "potato"],
    [/\bkale|\bcavolo nero/, "kale"],
    [/\b(romaine|iceberg|little gem|cos)? ?lettuce|\bmixed (salad )?leaves|\bsalad leaves|\brocket|\barugula/, "salad greens"],
    [/\bcabbage/, "cabbage"],
    [/\bcelery/, "celery"],
    [/\bleeks?/, "leek"],
    [/\bpeas\b|\bpetits pois|\bgarden peas/, "peas"],
    [/\bgreen beans?|\bstring beans?|\bfine beans/, "green beans"],
    [/\bsweetcorn|\bcorn (kernels|on the cob)|\bcorn\b(?! ?(flour|starch|meal))/, "corn"],
    [/\bavocados?/, "avocado"],
    [/\blemons?\b|\blemon (juice|zest)/, "lemon"],
    [/\blimes?\b|\blime (juice|zest)/, "lime"],
    [/\bapples?\b/, "apple"],
    [/\bbananas?/, "banana"],
    [/\bberries|\bstrawberr|\bblueberr|\braspberr/, "berries"],
    [/\bginger\b(?! (powder|ground))/, "ginger"],
    [/\beggs?\b|\begg yolks?|\begg whites?/, "eggs"],
    [/\bgreek yog(h)?urt|\byog(h)?urt/, "yogurt"],
    [/\bsour cream|\bcr[eè]me fra[iî]che/, "sour cream"],
    [/\bdouble cream|\bheavy cream|\bwhipping cream|\bsingle cream|\blight cream|\bheavy whipping cream|\bcream\b(?! cheese)/, "cream"],
    [/\bcream cheese|\bmascarpone/, "cream cheese"],
    [/\bfeta/, "feta"],
    [/\bmozzarella|\bburrata/, "mozzarella"],
    [/\bparmesan|\bparmigiano|\bpecorino|\bgrana padano/, "parmesan"],
    [/\bcheddar|\bmonterey jack|\bcolby|\bgruyere|\bgruyère|\bemmental|\bswiss cheese/, "cheddar"],
    [/\bricotta|\bcottage cheese/, "ricotta"],
    [/\bhalloumi|\bpaneer/, "paneer"],
    [/\bcheese\b/, "cheese"],
    [/\bpeanut butter/, "peanut butter"],
    [/\b(almond|cashew|nut) butter/, "nut butter"],
    [/\bcoconut (milk|cream)/, "coconut milk"],
    [/\b(oat|almond|soy|soya|rice) milk/, "plant milk"],
    [/\bbutter\b(?!milk|nut|bean| beans)/, "butter"],
    [/\bbuttermilk/, "buttermilk"],
    [/\b(whole |semi[- ]skimmed |skimmed |2% )?milk\b/, "milk"],
    [/\btofu/, "tofu"],
    [/\bbreadcrumbs?|\bpanko/, "breadcrumbs"],
    [/\bbread flour|\bstrong (white |wholemeal )?flour/, "flour"],
    [/\bbread\b|\bbaguette|\bsourdough|\bciabatta|\bbrioche|\bbuns?\b|\brolls?\b(?! oats)/, "bread"],
    [/\btortillas?|\bwraps?\b/, "tortillas"],
    [/\bspaghetti|\bpenne|\bfusilli|\blinguine|\btagliatelle|\brigatoni|\bmacaroni|\bfarfalle|\borzo|\bpasta\b|\blasagne sheets|\blasagna noodles/, "pasta"],
    [/\begg noodles|\brice noodles|\budon|\bsoba|\bramen|\bnoodles?\b/, "noodles"],
    [/\b(basmati|jasmine|long[- ]grain|arborio|brown|white|sushi)? ?rice\b(?! (vinegar|wine|noodles|paper))/, "rice"],
  ];

  function clean(name) {
    return String(name || "")
      .toLowerCase()
      .replace(/&amp;/g, "&")
      .replace(SIZE, " ")
      .replace(/-/g, " ")
      .replace(FILLER, " ")
      .replace(/\s+/g, " ")
      .trim();
  }

  function singular(word) {
    if (word === "leaves") return "leaf";
    if (/(ss|us|is)$/.test(word)) return word;
    if (/ies$/.test(word)) return word.slice(0, -3) + "y";
    if (/(oes|ches|shes|xes)$/.test(word)) return word.slice(0, -2);
    if (/s$/.test(word)) return word.slice(0, -1);
    return word;
  }

  function standardName(name) {
    const raw = String(name || "").toLowerCase();
    const c = clean(name);
    for (const [re, family] of FAMILIES) if (re.test(raw) || re.test(c)) return family;
    return c.split(" ").filter(Boolean).map(singular).join(" ");
  }

  // Words that make a food more specific without making it a different food
  const HARMLESS = new Set(["red", "green", "yellow", "orange", "white", "brown", "black", "purple", "golden", "baby", "young",
    "smoked", "wild", "plum", "cherry", "vine", "heirloom", "flat", "leaf", "curly", "mini", "jumbo", "fillet", "breast", "thigh", "leg", "wing"]);

  // Two names mean the same food: same standard name, or one is a more specific version of the other
  // ("red cabbage" / "cabbage"). "Sweet potato" isn't "potato" and "peanut butter" isn't "butter":
  // the extra words have to be harmless descriptions.
  function sameFood(a, b) {
    return sameStandard(standardName(a), standardName(b));
  }

  // The same check on names that are already standard (fast: used when matching a whole catalog)
  function sameStandard(x, y) {
    if (!x || !y) return false;
    if (x === y) return true;
    const xs = x.split(" ");
    const ys = y.split(" ");
    if (xs[xs.length - 1] !== ys[ys.length - 1]) return false;
    const [short, long] = xs.length <= ys.length ? [xs, ys] : [ys, xs];
    const extra = long.filter((w) => !short.includes(w));
    return short.every((w) => long.includes(w)) && extra.every((w) => HARMLESS.has(w));
  }

  /* ----------------------------- pantry staples ----------------------------- */
  // Assumed on hand, so a recipe never says "you'd need to buy salt". The recipe screen still
  // lets people mark any of these Missing.
  const PANTRY = /^(salt|sea salt|kosher salt|black pepper|pepper|white pepper|peppercorn|water|ice|olive oil|vegetable oil|sunflower oil|canola oil|rapeseed oil|oil|cooking spray|sesame oil|groundnut oil|coconut oil|sugar|caster sugar|brown sugar|granulated sugar|icing sugar|powdered sugar|demerara sugar|honey|maple syrup|golden syrup|flour|all purpose flour|plain flour|self raising flour|self rising flour|cornflour|cornstarch|corn starch|baking powder|baking soda|bicarbonate of soda|yeast|vanilla|vanilla extract|vinegar|white vinegar|red wine vinegar|white wine vinegar|balsamic vinegar|cider vinegar|apple cider vinegar|rice vinegar|soy sauce|light soy sauce|dark soy sauce|worcestershire sauce|ketchup|tomato ketchup|mustard|dijon mustard|english mustard|wholegrain mustard|mayonnaise|hot sauce|tabasco|fish sauce|oyster sauce|vegetable stock|chicken stock|beef stock|onion|garlic|rice|dried oregano|oregano|thyme|dried thyme|rosemary|bay leaf|bay leave|cumin|cumin seed|coriander|coriander seed|turmeric|garam masala|curry powder|chili powder|cinnamon|nutmeg|cloves|clove|cardamom|cardomom|allspice|ginger powder|mixed spice|italian seasoning|herbes de provence|smoked paprika|red pepper flake|sesame seed|stock|bouillon)$/;
  // Judged on the standard name, so plain "coriander" (fresh cilantro) isn't mistaken for the spice
  function isPantryStaple(name) {
    return PANTRY.test(standardName(name));
  }

  /* ----------------------------- allergens ----------------------------- */
  // Conservative on purpose: a false "contains dairy" costs a recipe; a missed one can hurt someone.
  const ALLERGY_RULES = {
    Celery: { words: /celery|celeriac/i },
    Coconut: { words: /coconut/i },
    Corn: { words: /\bcorn\b|sweetcorn|tortilla|polenta|cornmeal|cornflour|cornstarch|corn starch|corn syrup|grits/i },
    Dairy: { tags: ["Dairy"], words: /(?<!coconut |oat |almond |soy |rice )milk|cheese|feta|parmesan|parmigiano|pecorino|mozzarella|cheddar|ricotta|mascarpone|halloumi|paneer|gruy[eè]re|brie|camembert|gouda|yog(h)?urt|(?<!peanut |nut |almond |cashew |apple |shea )butter(?!nut)|buttermilk|cream(?! of tartar)|cr[eè]me|ghee|custard|whey|casein|lactose|ice cream|brioche|pesto|bechamel|béchamel/i },
    Eggs: { tags: ["Eggs"], words: /\beggs?\b(?! ?plants?)|egg (yolk|white)|mayonnaise|\bmayo\b|aioli|meringue|custard|brioche|egg noodles|hollandaise|b[eé]arnaise/i },
    Fish: { tags: ["Fish"], words: /\bfish\b|fish sauce|salmon|tuna|\bcod\b|haddock|pollock|hake|anchov|sardine|mackerel|tilapia|trout|sea bass|halibut|worcestershire|caesar|nam pla|bonito|dashi/i },
    Gluten: { tags: ["Gluten"], words: /flour(?! tortilla)|bread|breadcrumb|panko|pasta|noodle|spaghetti|penne|fusilli|linguine|tagliatelle|macaroni|lasagn|orzo|couscous|bulgur|pita|naan|wheat|barley|rye|spelt|semolina|seitan|soy sauce|teriyaki|hoisin|pastry|pie crust|biscuit|cracker|cake|beer|ale|stout|malt|tortilla|wrap|bun|brioche|crouton|udon|ramen|gnocchi|dumpling/i },
    Mustard: { words: /mustard/i },
    Peanuts: { tags: ["Peanuts"], words: /peanut|groundnut|satay/i },
    Sesame: { tags: ["Sesame"], words: /sesame|tahini|hummus|houmous|za'?atar|halva/i },
    Shellfish: { tags: ["Shellfish"], words: /shrimp|prawn|crab|lobster|crayfish|langoustine|clam|mussel|scallop|oyster|squid|calamari|octopus|cockle|oyster sauce/i },
    Soy: { tags: ["Soy"], words: /\bsoy|soya|tofu|edamame|miso|tempeh|teriyaki|hoisin/i },
    Sulfites: { words: /wine|vinegar|dried fruit|raisin|sultana|dried apricot|prune|cider|sherry|port\b/i },
    "Tree nuts": { tags: ["Tree nuts"], words: /almond|cashew|walnut|pecan|pistachio|hazelnut|macadamia|brazil nut|pine nut|pesto|praline|marzipan|frangipane|nutella|\bnuts?\b(?!meg)/i },
    Wheat: { tags: ["Gluten"], words: /flour(?! tortilla)|bread|breadcrumb|panko|pasta|noodle|spaghetti|penne|fusilli|linguine|tagliatelle|macaroni|lasagn|orzo|couscous|bulgur|pita|naan|wheat|semolina|seitan|soy sauce|teriyaki|hoisin|pastry|biscuit|cracker|cake|tortilla|wrap|bun|brioche|crouton|udon|gnocchi|dumpling/i },
  };

  function allergensFor(name) {
    const n = String(name || "");
    return Object.keys(ALLERGY_RULES).filter((a) => ALLERGY_RULES[a].words && ALLERGY_RULES[a].words.test(n))
      .map((a) => (a === "Wheat" ? "Gluten" : a))
      .filter((a, i, all) => all.indexOf(a) === i);
  }

  // Written-in allergies (for example "Kiwi") match by name
  function allergyHits(allergy, ingredients) {
    if (/^No allergies$/i.test(allergy)) return false;
    const rule = ALLERGY_RULES[allergy] || { words: new RegExp(String(allergy).replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i") };
    return (ingredients || []).some((i) =>
      (rule.tags || []).some((t) => (i.allergens || []).includes(t)) || (rule.words && rule.words.test(i.name || "")));
  }

  /* ----------------------------- dislikes ----------------------------- */
  const DISLIKE_RULES = {
    Mushrooms: /mushroom|shiitake|portobello|cremini|porcini|chanterelle/i,
    Olives: /\bolives?\b(?! oil)|kalamata|tapenade/i,
    // Plain "coriander" is the fresh herb in British recipes; ground coriander and seeds are a different taste
    Cilantro: /cilantro|(?<!ground )\bcoriander\b(?!\s*(seeds?|powder))/i,
    Tofu: /tofu/i,
    "Very spicy food": /scotch bonnet|habanero|bird'?s eye|ghost pepper|cayenne|chil(l)?i(es)? (flakes|powder)|\bchil(l)?i(es)?\b|jalape(n|ñ)o|sriracha|hot sauce|harissa|gochujang|chipotle|vindaloo|piri piri|peri peri/i,
  };
  function dislikesFor(name) {
    return Object.keys(DISLIKE_RULES).filter((d) => DISLIKE_RULES[d].test(String(name || "")));
  }

  /* ----------------------------- food safety ----------------------------- */
  const HIGH_RISK = /^(chicken|turkey|beef|ground beef|ground turkey|ground pork|ground lamb|pork|lamb|bacon|sausage|ham|salmon|tuna|shrimp|white fish|eggs|milk|cream|sour cream|yogurt|cream cheese|ricotta|mozzarella|feta|paneer|buttermilk|tofu)$/;
  function isHighRisk(name) {
    return HIGH_RISK.test(standardName(name)) || /\b(leftover|cooked|deli|fish|seafood|meat)\b/i.test(String(name || ""));
  }

  /* ----------------------------- learned shelf life ----------------------------- */
  // Blend what this person's food actually did into an estimate (Assignment #3: "a shelf life lookup,
  // adjusted by user outcomes"). shelfLife comes from the server (lib/learn.js), keyed by standard name:
  // { spoiledAfter: typical day it went bad, usedBy: longest it lasted and still got used, n }.
  // Shortens when their food went bad sooner. Lengthens only low-risk food, by at most 25%, and only
  // when it was always used and never went bad.
  function adjustShelfLife({ minDays, maxDays, name, highRisk }, shelfLife) {
    if (!Number.isFinite(maxDays) || !shelfLife) return { minDays, maxDays, learned: false };
    const seen = shelfLife[standardName(name)];
    if (!seen || !seen.n) return { minDays, maxDays, learned: false };
    const weight = Math.min(0.6, 0.2 * seen.n);                     // more history, more trust; never all of it
    let max = maxDays;
    if (Number.isFinite(seen.spoiledAfter) && seen.spoiledAfter < maxDays) {
      max = Math.round((1 - weight) * maxDays + weight * Math.max(0, seen.spoiledAfter - 1));   // a day of margin
    } else if (!(highRisk || isHighRisk(name)) && Number.isFinite(seen.usedBy) && seen.usedBy > maxDays && !Number.isFinite(seen.spoiledAfter)) {
      max = Math.min(Math.round(maxDays * 1.25), Math.round((1 - weight) * maxDays + weight * seen.usedBy));
    }
    if (max === maxDays) return { minDays, maxDays, learned: false };
    return { minDays: Number.isFinite(minDays) ? Math.min(minDays, max) : minDays, maxDays: max, learned: true };
  }

  const api = { adjustShelfLife, standardName, sameFood, sameStandard, isPantryStaple, allergensFor, allergyHits, dislikesFor, isHighRisk, ALLERGY_RULES, DISLIKE_RULES };
  (typeof window !== "undefined" ? window : globalThis).FFFood = api;
})();
