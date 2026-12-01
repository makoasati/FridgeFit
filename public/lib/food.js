/*
 * FridgeFit: shared food rules, used by the browser, the server and the recipe import.
 *
 *   standardName(name)      "Organic Baby Spinach 5oz" → "spinach"; "Chicken Thighs" → "chicken"
 *   sameFood(a, b)          do two names mean the same food for recipe matching?
 *   isPantryStaple(name)    salt, oil, flour, spices... assumed on hand, never "to buy"
 *   allergensFor(name)      ["Dairy", "Gluten", ...] by the rules below (conservative on purpose)
 *   allergyHits(allergy, ingredients)   does any ingredient trigger this allergy?
 *   dislikesFor(name)       ["Mushrooms", ...] matching the quiz's dislike options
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
    // Spices sold as "berries" aren't fruit: "Allspice berries" must not match strawberries in the kitchen
    [/\ballspice/, "allspice"],
    [/\bjuniper/, "juniper berries"],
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
    // Soft fresh cheeses. Farmer's cheese and quark used to fall through to plain "cheese" and match any
    // block of cheese in the kitchen
    [/\bricotta|\bcottage cheese|\bfarmers?'?s? cheese|\bfarmer cheese|\bquark|\btvorog|\bqueso fresco|\bpot cheese|\bimeruli/, "ricotta"],
    [/\bhalloumi|\bpaneer/, "paneer"],
    [/\bgoat'?s? cheese|\bch[eè]vre/, "goat cheese"],
    [/\bblue cheese|\bgorgonzola|\broquefort|\bstilton|\bdolcelatte/, "blue cheese"],
    [/\bcheese\b/, "cheese"],
    [/\bpeanut butter/, "peanut butter"],
    [/\b(almond|cashew|nut) butter/, "nut butter"],
    [/\bcoconut (milk|cream)/, "coconut milk"],
    [/\b(oat|almond|soy|soya|rice) milk/, "plant milk"],
    [/\bbutter\b(?!milk|nut|bean| beans)/, "butter"],
    [/\bbuttermilk/, "buttermilk"],
    // Not milk chocolate, coconut/almond/oat/soy milk, or condensed/evaporated/powdered milk
    [/(?<!(coconut|almond|oat|soy|soya|rice|condensed|evaporated|powdered) )\b(whole |semi[- ]skimmed |skimmed |2% )?milk\b(?! ?(chocolate|powder|choc))/, "milk"],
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

  // Prepared dishes and leftovers ("Moroccan chicken salad", "soup leftovers", "pimento cheese spread") are their
  // own food: they must not count as the raw ingredient a recipe needs (chicken, cheese).
  const PREPARED = /\b(leftovers?|salad(?! (leaves|leaf|greens|onions?|cream|cress))|spread|soup|dip|sandwich(es)?|casserole|stew|lasagn[ae](?! (sheets|noodles))|baked dish)\b/;

  function standardName(name) {
    const raw = String(name || "").toLowerCase();
    const c = clean(name);
    if (PREPARED.test(raw)) return c.split(" ").filter(Boolean).map(singular).join(" ");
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
  // Naturally gluten-free foods whose names look like wheat ones ("rice flour", "buckwheat", "corn tortillas")
  const GLUTEN_FREE = /\b(gluten[- ]free|rice (flour|noodles?|paper)|corn ?(flour|starch|tortillas?)|cornflour|cornstarch|maize|polenta|chickpea flour|gram flour|besan|cassava|tapioca|potato (flour|starch)|almond (flour|meal)|coconut flour|buckwheat|sorghum|teff|millet|arrowroot|breadfruit)\b/i;
  // Conservative on purpose: a false "contains dairy" costs a recipe; a missed one can hurt someone.
  const ALLERGY_RULES = {
    Celery: { words: /celery|celeriac/i },
    Coconut: { words: /coconut/i },
    Corn: { words: /\bcorn\b|sweetcorn|tortilla|polenta|cornmeal|cornflour|cornstarch|corn starch|corn syrup|grits/i },
    Dairy: { tags: ["Dairy"], words: /(?<!coconut |oat |almond |soy |rice )milk|cheese|feta|parmesan|parmigiano|pecorino|mozzarella|cheddar|ricotta|mascarpone|halloumi|paneer|gruy[eè]re|brie|camembert|gouda|yog(h)?urt|(?<!peanut |nut |almond |cashew |apple |shea )butter(?!nut)|buttermilk|cream(?! of tartar)|cr[eè]me|ghee|custard|whey|casein|lactose|ice cream|brioche|pesto|bechamel|béchamel/i },
    Eggs: { tags: ["Eggs"], words: /\beggs?\b(?! ?plants?)|egg (yolk|white)|mayonnaise|\bmayo\b|aioli|meringue|custard|brioche|egg noodles|hollandaise|b[eé]arnaise/i },
    Fish: { tags: ["Fish"], words: /\bfish\b|fish sauce|salmon|tuna|\bcod\b|haddock|pollock|hake|anchov|sardine|mackerel|tilapia|trout|sea bass|halibut|worcestershire|caesar|nam pla|bonito|dashi/i },
    Gluten: { tags: ["Gluten"], safe: GLUTEN_FREE, words: /flour(?! tortilla)|\bbread(?!fruit)|breadcrumb|panko|pasta|noodle|spaghetti|penne|fusilli|linguine|tagliatelle|macaroni|lasagn|orzo|couscous|bulgur|pita|naan|wheat|barley|\brye\b|spelt|semolina|seitan|soy sauce|teriyaki|hoisin|pastry|pie crust|biscuit|cracker|cake|\bbeer|\bale\b|\bstout\b|\bmalt|tortilla|\bwraps?\b|\bbuns?\b|brioche|crouton|udon|ramen|gnocchi|dumpling/i },
    Mustard: { words: /mustard/i },
    Peanuts: { tags: ["Peanuts"], words: /peanut|groundnut|satay/i },
    Sesame: { tags: ["Sesame"], words: /sesame|tahini|hummus|houmous|za'?atar|halva/i },
    Shellfish: { tags: ["Shellfish"], words: /shrimp|prawn|crab|lobster|crayfish|langoustine|clam|mussel|scallop|oyster|squid|calamari|octopus|cockle|oyster sauce/i },
    Soy: { tags: ["Soy"], words: /\bsoy|soya|tofu|edamame|miso|tempeh|teriyaki|hoisin/i },
    Sulfites: { words: /wine|vinegar|dried fruit|raisin|sultana|dried apricot|prune|cider|sherry|port\b/i },
    "Tree nuts": { tags: ["Tree nuts"], words: /almond|cashew|walnut|pecan|pistachio|hazelnut|macadamia|brazil nut|pine nut|pesto|praline|marzipan|frangipane|nutella|\bnuts?\b(?!meg)/i },
    Wheat: { tags: ["Gluten"], safe: GLUTEN_FREE, words: /flour(?! tortilla)|\bbread(?!fruit)|breadcrumb|panko|pasta|noodle|spaghetti|penne|fusilli|linguine|tagliatelle|macaroni|lasagn|orzo|couscous|bulgur|pita|naan|wheat|semolina|seitan|soy sauce|teriyaki|hoisin|pastry|biscuit|cracker|cake|tortilla|\bwraps?\b|\bbuns?\b|brioche|crouton|udon|gnocchi|dumpling/i },
  };

  function allergensFor(name) {
    const n = String(name || "");
    return Object.keys(ALLERGY_RULES).filter((a) => ALLERGY_RULES[a].words && ALLERGY_RULES[a].words.test(n))
      .map((a) => (a === "Wheat" ? "Gluten" : a))
      .filter((a, i, all) => all.indexOf(a) === i);
  }

  // Anything typed in ("Almonds", "kiwi") matches the word, singular or plural ("almond", "kiwis")
  function termRegex(term) {
    const words = String(term || "").trim().toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const stem = words.replace(/(ies)$/, "(y|ies)").replace(/(?<!s)(es|s)$/, "");
    return new RegExp(`\\b${stem}(s|es)?\\b`, "i");
  }

  // Other names people use for the same allergy, and a few groups that need their own word list
  const ALLERGY_ALIASES = {
    Milk: "Dairy", Lactose: "Dairy", "Cow's milk": "Dairy",
    Crustaceans: "Shellfish", Molluscs: "Shellfish", Mollusks: "Shellfish",
    "Tree nut": "Tree nuts", Nuts: "Tree nuts",
    "Red meat (alpha-gal)": { words: /\b(beef|steak|pork|lamb|mutton|goat|venison|veal|bacon|ham|sausages?|chorizo|pancetta|prosciutto|salami|gelatin|lard|mince)\b/i },
    Nightshades: { words: /\b(tomato(es)?|potato(es)?|eggplants?|aubergines?|peppers?|paprika|chil(l)?i(es)?|cayenne|jalape(n|ñ)os?|goji)\b/i },
  };
  function allergyRule(allergy) {
    const alias = ALLERGY_ALIASES[allergy];
    return ALLERGY_RULES[allergy] || (typeof alias === "string" ? ALLERGY_RULES[alias] : alias) || { words: termRegex(allergy) };
  }
  function allergyHits(allergy, ingredients) {
    if (!allergy || /^No allergies$/i.test(allergy)) return false;
    const rule = allergyRule(allergy);
    return (ingredients || []).some((i) =>
      (rule.tags || []).some((t) => (i.allergens || []).includes(t))
      || (rule.words && rule.words.test(i.name || "") && !(rule.safe && rule.safe.test(i.name || ""))));
  }

  // The most common ones, for the search dropdowns in the quiz (people can still type anything)
  const COMMON_ALLERGIES = ["Peanuts", "Tree nuts", "Dairy", "Eggs", "Fish", "Shellfish", "Soy", "Wheat", "Gluten", "Sesame",
    "Mustard", "Celery", "Sulfites", "Lupin", "Corn", "Coconut", "Almonds", "Cashews", "Walnuts", "Pecans", "Pistachios",
    "Hazelnuts", "Macadamia nuts", "Brazil nuts", "Shrimp", "Crab", "Lobster", "Molluscs", "Milk", "Lactose", "Oats",
    "Buckwheat", "Strawberries", "Kiwi", "Bananas", "Avocado", "Peaches", "Apples", "Tomatoes", "Garlic", "Onions",
    "Mushrooms", "Red meat (alpha-gal)", "Nightshades"];
  const COMMON_DISLIKES = ["Mushrooms", "Olives", "Cilantro", "Tofu", "Very spicy food", "Onions", "Garlic", "Tomatoes",
    "Bell peppers", "Eggplant", "Zucchini", "Broccoli", "Cauliflower", "Brussels sprouts", "Cabbage", "Kale", "Spinach",
    "Celery", "Beets", "Peas", "Corn", "Avocado", "Coconut", "Raisins", "Pickles", "Capers", "Anchovies", "Blue cheese",
    "Goat cheese", "Feta", "Mayonnaise", "Seafood", "Fish", "Shrimp", "Salmon", "Tuna", "Lamb", "Pork", "Beef", "Liver",
    "Eggs", "Beans", "Lentils", "Chickpeas", "Quinoa", "Ginger", "Fennel", "Dill", "Parsley", "Mint", "Cumin", "Curry",
    "Vinegar", "Sweet potatoes", "Pineapple", "Bananas", "Nuts"];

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
  // A few broader dislikes that a single word wouldn't catch
  const DISLIKE_EXTRA = {
    Seafood: /\b(fish|salmon|tuna|cod|haddock|prawns?|shrimps?|crab|lobster|mussels?|clams?|scallops?|squid|octopus|anchov(y|ies)|sardines?|mackerel|oysters?)\b/i,
    Nuts: /\b(nuts?|almonds?|cashews?|walnuts?|pecans?|pistachios?|hazelnuts?|peanuts?|macadamias?)\b/i,
    Spicy: DISLIKE_RULES["Very spicy food"], "Spicy food": DISLIKE_RULES["Very spicy food"], Coriander: DISLIKE_RULES.Cilantro,
    // Sweet peppers, not the spice: skip black/white/ground/Sichuan pepper, peppercorns, pepper flakes
    // A bare "pepper" is usually the spice, so only named sweet peppers or plural "peppers" count
    "Bell peppers": /\b(bell|red|green|yellow|orange|sweet|roasted) peppers?\b(?!\s?(flakes|corns?|powder|sauce))|(?<!(black|white|ground|chil(l)?i|sichuan|szechuan) )\bpeppers\b|capsicum/i,
  };
  // Does a disliked food (built-in or typed in) appear in these ingredients?
  function dislikeHits(dislike, ingredients) {
    if (!dislike || /^No dislikes$/i.test(dislike)) return false;
    const rule = DISLIKE_RULES[dislike] || DISLIKE_EXTRA[dislike] || termRegex(dislike);
    return (ingredients || []).some((i) => rule.test(String(i.name || "")));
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

  /* ----------------------------- dietary needs ----------------------------- */
  // Checked on every ingredient and the recipe name, plus the recipe's category, so a recipe that's
  // labelled wrong (or not at all) still can't slip through. Conservative: when in doubt, it's out.
  const MEAT = /\b(chicken|beef|steak|pork|lamb|mutton|goat|veal|venison|rabbit|duck(?! sauce)|goose|turkey|quail|pheasant|bacon|ham|gammon|sausages?|chorizo|pancetta|prosciutto|salami|pepperoni|bresaola|mince|minced meat|meatballs?|burgers?|oxtail|brisket|liver|kidneys?(?! beans?)|black pudding|haggis|gelatine?|marshmallows?|lard|suet(?! \(?veg)|dripping|bone broth|(chicken|beef|lamb|pork|ham|meat|bone) (stock|broth|bouillon|cubes?|gravy)|(?<!(vegetable|veg|vegan|vegetarian|mushroom|miso) )(stock cubes?|bouillon|gravy)|oyster sauce|nduja|biltong|jerky)\b/i;
  const FISH = /\b(fish|salmon|tuna|cod|haddock|hake|pollock|tilapia|sea ?bass|bream|trout|mackerel|sardines?|anchov(y|ies)|herring|kipper|monkfish|halibut|plaice|sole|swordfish|caviar|roe|prawns?|shrimps?|crab|lobster|crayfish|langoustines?|mussels?|clams?|oysters?(?! mushrooms?)|scallops?|squid|calamari|octopus|cockles|whelks|fish sauce|worcestershire|bonito|dashi|nam pla)\b/i;
  const SHELLFISH = /\b(prawns?|shrimps?|crab|lobster|crayfish|langoustines?|mussels?|clams?|oysters?|scallops?|squid|calamari|octopus|cockles|whelks|oyster sauce)\b/i;
  const PORK = /\b(pork|bacon|ham|gammon|sausages?|chorizo|pancetta|prosciutto|salami|pepperoni|nduja|lard|gelatine?|black pudding)\b/i;
  const BEEF = /\b(beef|steak|veal|mince|minced meat|oxtail|brisket|bresaola|corned|biltong|beef (stock|broth|gravy))\b/i;
  const ALCOHOL = /\b(wine(?! vinegar)|beer|ale\b|lager|stout|cider(?! vinegar)|rum|brandy|cognac|vodka|whisk(e)?y|bourbon|scotch(?! bonnet| egg)|gin\b|tequila|sherry(?! vinegar)|port\b(?! ?salut)|vermouth|marsala|madeira|liqueur|amaretto|kirsch|cointreau|grand marnier|baileys|kahlua|champagne|prosecco|sake|mirin|shaoxing|calvados|armagnac|schnapps|limoncello|absinthe)\b/i;
  const HONEY = /\bhoney\b/i;
  const CARBS = /\b(pasta|spaghetti|penne|fusilli|linguine|tagliatelle|macaroni|lasagne|noodles|rice|bread|baguette|ciabatta|buns?|rolls?|tortillas?|pitta|pita|naan|flour|potato(es)?|sugar|couscous|bulgur|quinoa|oats|porridge|cereal|crackers|biscuits?|cake|pastry|pizza)\b/i;
  const MEAT_CATEGORIES = ["Beef", "Pork", "Lamb", "Chicken", "Goat", "Seafood"];

  const DIETS = {
    Vegetarian: { blocks: (n) => MEAT.test(n) || FISH.test(n), categories: MEAT_CATEGORIES },
    Vegan: { blocks: (n) => MEAT.test(n) || FISH.test(n) || HONEY.test(n) || allergyHits("Dairy", [{ name: n }]) || allergyHits("Eggs", [{ name: n }]), categories: MEAT_CATEGORIES },
    Pescatarian: { blocks: (n) => MEAT.test(n), categories: ["Beef", "Pork", "Lamb", "Chicken", "Goat"] },
    Halal: { blocks: (n) => PORK.test(n) || ALCOHOL.test(n), categories: ["Pork"], note: "Recipes have no pork or alcohol. Choose halal-certified meat when you shop." },
    Kosher: { blocks: (n) => PORK.test(n) || SHELLFISH.test(n), categories: ["Pork"], mixing: true, note: "Recipes have no pork or shellfish and don't mix meat with dairy. Choose kosher-certified ingredients when you shop." },
    "No pork": { blocks: (n) => PORK.test(n), categories: ["Pork"] },
    "No beef": { blocks: (n) => BEEF.test(n), categories: ["Beef"] },
    "No alcohol": { blocks: (n) => ALCOHOL.test(n) },
    "Gluten-free": { blocks: (n) => allergyHits("Gluten", [{ name: n }]) || allergyHits("Wheat", [{ name: n }]) },
    "Dairy-free": { blocks: (n) => allergyHits("Dairy", [{ name: n }]) },
    "Low-carb": { soft: (n) => CARBS.test(n) },     // a preference: fewer carb-heavy recipes, not a ban
  };
  const DIET_OPTIONS = Object.keys(DIETS);

  // Does this recipe break the diet? (ingredients: [{ name, allergens }], plus the recipe's name and category)
  function dietBlocks(diet, recipe) {
    const rule = DIETS[diet];
    if (!rule || rule.soft) return false;
    if ((rule.categories || []).includes(recipe.category)) return true;
    const names = [...(recipe.ingredients || []).map((i) => i.name || ""), recipe.name || ""];
    if (names.some((n) => rule.blocks(n))) return true;
    if (rule.mixing) {                                                      // kosher: no meat with dairy
      const meat = names.some((n) => MEAT.test(n)) || ["Beef", "Lamb", "Chicken", "Goat"].includes(recipe.category);
      if (meat && names.some((n) => allergyHits("Dairy", [{ name: n }]))) return true;
    }
    return false;
  }
  // Is one food (a swap, a shopping item) off-limits for the diet?
  function dietBlocksFood(diet, name) {
    const rule = DIETS[diet];
    return !!(rule && !rule.soft && rule.blocks(String(name || "")));
  }
  // How carb-heavy a recipe is, for the low-carb preference (0 to 1)
  function carbShare(recipe) {
    const ings = recipe.ingredients || [];
    return ings.length ? ings.filter((i) => CARBS.test(i.name || "")).length / ings.length : 0;
  }
  const dietNote = (diet) => (DIETS[diet] && DIETS[diet].note) || "";

  /* ----------------------------- cuisines ----------------------------- */
  // What each cuisine people can pick covers in the recipe catalog (TheMealDB names areas by
  // country: "Thai", "India", "Saudi Arabian"...). Anything not listed matches by its own name.
  const CUISINE_GROUPS = {
    "East & Southeast Asian": ["Asian", "Chinese", "Japanese", "Korean", "Thai", "Vietnamese", "Malaysian", "Filipino", "Indonesian"],
    "Middle Eastern": ["Middle Eastern", "Saudi Arabian", "Syrian", "Lebanese", "Turkish", "Egyptian", "Moroccan", "Tunisian", "Algerian", "Iranian"],
    Mediterranean: ["Mediterranean", "Greek", "Spanish", "Italian", "Middle Eastern", "Moroccan", "Turkish", "Lebanese"],
    French: ["French", "France"],
    Indian: ["Indian", "India"],
    Caribbean: ["Caribbean", "Jamaican"],
    Ethiopian: ["Ethiopian", "African"],
    Mexican: ["Mexican"],
    Italian: ["Italian"],
    American: ["American", "United States"],
    "Latin American": ["Mexican", "Argentina", "Venezuela", "Uruguayan", "Brazilian", "Peruvian", "Colombian"],
    African: ["African", "Ethiopian", "Algerian", "Moroccan", "Egyptian", "Kenyan", "Nigerian"],
    European: ["European", "British", "France", "French", "Netherlands", "Norway", "Slovakia", "Spanish", "Italian", "Greek", "Polish", "Irish"],
    Asian: ["Asian", "Chinese", "Japanese", "Korean", "Thai", "Vietnamese", "Malaysian", "Indian", "India"],
  };
  // Does liking this pick mean liking a recipe of that cuisine?
  function cuisineCovers(pick, cuisine) {
    if (!pick || !cuisine) return false;
    const p = String(pick).toLowerCase(), c = String(cuisine).toLowerCase();
    return p === c || (CUISINE_GROUPS[pick] || []).some((x) => x.toLowerCase() === c);
  }

  const api = { CUISINE_GROUPS, cuisineCovers, DIET_OPTIONS, dietBlocks, dietBlocksFood, carbShare, dietNote, adjustShelfLife, termRegex, dislikeHits, COMMON_ALLERGIES, COMMON_DISLIKES, standardName, sameFood, sameStandard, isPantryStaple, allergensFor, allergyHits, dislikesFor, isHighRisk, ALLERGY_RULES, DISLIKE_RULES };
  (typeof window !== "undefined" ? window : globalThis).FFFood = api;
})();
