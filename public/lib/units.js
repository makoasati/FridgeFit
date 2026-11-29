/* Units: every recipe amount in US (cups, oz, lb, °F, inches) or metric (g, ml, °C, cm).
   Shared by the browser (window.FFUnits) and the tests. Recipes from TheMealDB mix both, plus spoons,
   counts and "a pinch", so amounts are parsed, converted only where a conversion makes sense, and
   left as written otherwise (spoons, counts and vague amounts read the same in both systems).

   parseAmount("2-1/2 cups chopped") → { qty: 2.5, qtyMax: null, unit: "cup", rest: "chopped" }
   formatAmount("375g", "us")        → "13 oz"
   convertText("Bake at 180C", "us") → "Bake at 180C (350°F)"
   shoppingAmount("375g")            → { v: 375, u: "g" }, formatShopping({ v: 375, u: "g" }, "us") → "about 1 lb" */
(function () {
  const UNITS = {
    // mass (base g)
    mg: { dim: "mass", to: 0.001, sys: "metric" }, g: { dim: "mass", to: 1, sys: "metric" }, kg: { dim: "mass", to: 1000, sys: "metric" },
    oz: { dim: "mass", to: 28.35, sys: "us" }, lb: { dim: "mass", to: 453.6, sys: "us" },
    // volume (base ml)
    ml: { dim: "vol", to: 1, sys: "metric" }, cl: { dim: "vol", to: 10, sys: "metric" }, dl: { dim: "vol", to: 100, sys: "metric" }, l: { dim: "vol", to: 1000, sys: "metric" },
    floz: { dim: "vol", to: 29.57, sys: "us" }, cup: { dim: "vol", to: 240, sys: "us" }, pint: { dim: "vol", to: 568, sys: "us" },   // TheMealDB is British: imperial pint
    quart: { dim: "vol", to: 946, sys: "us" }, gallon: { dim: "vol", to: 3785, sys: "us" },
    // spoons: the same words in both systems, never converted
    tsp: { dim: "spoon", to: 5, sys: "both" }, tbsp: { dim: "spoon", to: 15, sys: "both" },
    // length (base cm)
    mm: { dim: "len", to: 0.1, sys: "metric" }, cm: { dim: "len", to: 1, sys: "metric" }, inch: { dim: "len", to: 2.54, sys: "us" },
    // butter sticks (US)
    stick: { dim: "mass", to: 113, sys: "us" },
  };
  const ALIASES = [
    [/^(mg|milligrams?)$/, "mg"], [/^(g|gr|grs|grams?|grammes?)$/, "g"], [/^(kg|kgs|kilos?|kilograms?)$/, "kg"],
    [/^(oz|ozs|ounces?)$/, "oz"], [/^(lb|lbs|pounds?)$/, "lb"],
    [/^(ml|mls|millilit(re|er)s?)$/, "ml"], [/^(cl|centilit(re|er)s?)$/, "cl"], [/^(dl|decilit(re|er)s?)$/, "dl"], [/^(l|ltr|lit(re|er)s?)$/, "l"],
    [/^(fl ?oz|fluid ounces?)$/, "floz"], [/^(c|cups?)$/, "cup"], [/^(pints?|pt)$/, "pint"], [/^(quarts?|qt)$/, "quart"], [/^(gallons?|gal)$/, "gallon"],
    [/^(tsp|tsps|teaspoons?|t)$/, "tsp"], [/^(tbsp|tbsps|tbs|tblsp|tbl|tablespoons?|dessert ?spoons?)$/, "tbsp"],
    [/^(mm|millimet(re|er)s?)$/, "mm"], [/^(cm|centimet(re|er)s?)$/, "cm"], [/^(in|inch|inches|")$/, "inch"],
    [/^(sticks?)$/, "stick"],
  ];
  const unitOf = (word) => {
    const w = String(word || "").toLowerCase().replace(/\.$/, "");
    for (const [re, u] of ALIASES) if (re.test(w)) return u;
    return null;
  };

  const VULGAR = { "½": 0.5, "⅓": 1 / 3, "⅔": 2 / 3, "¼": 0.25, "¾": 0.75, "⅛": 0.125, "⅜": 0.375, "⅝": 0.625, "⅞": 0.875, "⅕": 0.2 };
  // "2", "2.5", "2,5", "1/2", "2-1/2", "1 1/2", "1½", "½"
  // Order matters: mixed and plain fractions before whole numbers, or "1/2" would read as "1"
  const NUM = "(?:\\d+(?:\\s+|-)\\d+\\/\\d+|\\d+\\/\\d+|\\d*\\s?[½⅓⅔¼¾⅛⅜⅝⅞⅕]|\\d+(?:[.,]\\d+)?)";
  function toNumber(s) {
    s = String(s).trim();
    let m;
    if ((m = /^(\d+)?\s*([½⅓⅔¼¾⅛⅜⅝⅞⅕])$/.exec(s))) return (Number(m[1]) || 0) + VULGAR[m[2]];
    if ((m = /^(\d+)(?:\s+|-)(\d+)\/(\d+)$/.exec(s))) return Number(m[1]) + Number(m[2]) / Number(m[3]);
    if ((m = /^(\d+)\/(\d+)$/.exec(s))) return Number(m[1]) / Number(m[2]);
    return Number(s.replace(",", "."));
  }

  const AMOUNT_RE = new RegExp(`^\\s*(${NUM})(?:\\s*(?:-|–|to)\\s*(${NUM}))?\\s*([a-zA-Z"]+(?:\\s?oz)?\\.?)?\\s*(.*)$`);
  function parseAmount(text) {
    const raw = String(text || "").trim();
    // "25g/1oz" or "200ml (7fl oz)": keep the first measure
    const first = raw.split(/(?<=[a-zA-Z.])\s*\/\s*(?=[\d½⅓⅔¼¾⅛])|\s*\((?=[\d½⅓⅔¼¾⅛])/)[0];   // "25g/1oz", "200ml (7fl oz)", not "1/2"
    const m = AMOUNT_RE.exec(first);
    if (!m) return { qty: null, qtyMax: null, unit: null, rest: raw };
    let unit = unitOf(m[3]);
    let rest = (m[4] || "").trim();
    if (!unit && m[3]) rest = `${m[3]} ${rest}`.trim();          // "2 large", "6 cloves": no unit, keep the word
    if (unit === "tsp" && m[3] === "T") unit = "tbsp";               // capital T is a tablespoon
    const qty = toNumber(m[1]);
    const qtyMax = m[2] ? toNumber(m[2]) : null;
    if (!Number.isFinite(qty)) return { qty: null, qtyMax: null, unit: null, rest: raw };
    return { qty, qtyMax: Number.isFinite(qtyMax) ? qtyMax : null, unit, rest };
  }

  /* ---------- formatting ---------- */
  const FRACTIONS = [[0, ""], [0.125, "⅛"], [0.25, "¼"], [1 / 3, "⅓"], [0.5, "½"], [2 / 3, "⅔"], [0.75, "¾"], [1, ""]];
  function frac(x, allowEighths = false) {
    const whole = Math.floor(x + 1e-9);
    let best = FRACTIONS[0];
    for (const f of FRACTIONS) {
      if (!allowEighths && f[1] === "⅛") continue;
      if (Math.abs(x - whole - f[0]) < Math.abs(x - whole - best[0])) best = f;
    }
    const w = whole + (best[0] === 1 ? 1 : 0);
    if (!best[1] || best[0] === 1) return String(w || (x > 0 ? (allowEighths ? "⅛" : "¼") : "0"));
    return `${w || ""}${best[1]}`;
  }
  const roundTo = (x, step) => Math.round(x / step) * step;
  function niceMetric(v) {
    if (v < 10) return Math.round(v * 10) / 10 === Math.round(v) ? String(Math.round(v)) : String(Math.round(v * 10) / 10);
    if (v < 100) return String(roundTo(v, 5));
    if (v < 1000) return String(roundTo(v, 10));
    return String(Math.round(v / 100) / 10);    // for kg / l
  }

  // A base value (g, ml or cm) written in one system
  function formatBase(base, dim, system) {
    if (dim === "mass") {
      if (system === "metric") return base >= 1000 ? `${niceMetric(base)} kg` : `${niceMetric(base)} g`;
      const oz = base / 28.35;
      if (oz >= 16) return `${frac(oz / 16)} lb`;
      return `${oz < 4 ? frac(oz) : String(roundTo(oz, 0.5)).replace(".5", "½")} oz`;
    }
    if (dim === "vol") {
      if (system === "metric") return base >= 1000 ? `${niceMetric(base)} l` : `${niceMetric(base)} ml`;
      if (base < 14) return `${frac(base / 4.93)} tsp`;
      if (base < 59) return `${frac(base / 14.79)} tbsp`;
      const cups = base / 236.6;
      if (cups > 8) return `${frac(base / 946)} quarts`;
      return `${frac(cups)} cup${cups > 1.1 ? "s" : ""}`;
    }
    if (dim === "len") {
      if (system === "metric") return `${base < 1 ? Math.round(base * 10) + " mm" : (Math.round(base * 2) / 2) + " cm"}`;
      const inches = base / 2.54;
      const shown = inches > 3 ? String(Math.round(inches * 2) / 2).replace(".5", "½") : frac(inches);   // "8 inches", "1¼ inches"
      return `${shown} inch${inches > 1.1 ? "es" : ""}`;
    }
    return "";
  }

  const UNIT_WORD = { cup: (q) => (q > 1 ? "cups" : "cup"), inch: (q) => (q > 1 ? "inches" : "inch"), pint: (q) => (q > 1 ? "pints" : "pint"),
    quart: (q) => (q > 1 ? "quarts" : "quart"), gallon: (q) => (q > 1 ? "gallons" : "gallon"), stick: (q) => (q > 1 ? "sticks" : "stick"), floz: () => "fl oz" };

  /* An amount as written in the recipe, shown in the person's system. Only weights, volumes and
     lengths from the other system are converted; everything else is returned as written. */
  function formatAmount(text, system) {
    const raw = String(text || "").trim();
    const a = parseAmount(raw);
    const info = a.unit && UNITS[a.unit];
    if (info && info.sys !== "both" && info.sys !== system) {
      const one = (q) => formatBase(q * info.to, info.dim, system);
      const amount = a.qtyMax ? `${one(a.qty).replace(/ \S+$/, "")}-${one(a.qtyMax)}` : one(a.qty);
      return a.rest ? `${amount} ${replaceMeasures(a.rest, system)}` : amount;   // "2kg cut into 3cm cubes"
    }
    // The measure isn't at the start ("2 x 400g tins", "3 rashers (100g)", "1/2-inch cubes"): convert it in place
    return replaceMeasures(raw, system);
  }

  function replaceMeasures(text, system) {
    return String(text || "").replace(TEXT_AMOUNT_RE, (m, a, b, word) => {
      const unit = unitOf(word.replace(/\.$/, ""));
      const info = unit && UNITS[unit];
      const q = toNumber(a);
      if (!info || info.sys === "both" || info.sys === system || !Number.isFinite(q)) return m;
      const qb = b != null ? toNumber(b) : NaN;
      return Number.isFinite(qb)
        ? `${formatBase(q * info.to, info.dim, system).replace(/ \S+$/, "")}-${formatBase(qb * info.to, info.dim, system)}`
        : formatBase(q * info.to, info.dim, system);
    });
  }

  /* ---------- temperatures and amounts inside step text ---------- */
  const cToF = (c) => Math.round((c * 9) / 5 + 32);
  const fToC = (f) => Math.round(((f - 32) * 5) / 9);
  const niceTemp = (t) => Math.round(t / 5) * 5;
  const ovenF = (f) => (f >= 250 ? Math.round(f / 25) * 25 : niceTemp(f));   // US ovens: 325, 350, 375...
  const TEMP_RE = /(\d{2,3})\s?(?:°|º|degrees?|deg\.?)?\s?(C|F|celsius|fahrenheit)\b(?![a-z])/gi;
  // "400g", "1/2 cup", "8-ounce", "1/2-inch", "2 L"
  const TEXT_AMOUNT_RE = new RegExp(`(${NUM})(?:\\s?(?:-|–|to)\\s?(${NUM}))?\\s?-?\\s?(kg|g|grams?|ml|millilit(?:re|er)s?|l|lit(?:re|er)s?|cm|mm|oz|ounces?|lbs?|pounds?|cups?|inch(?:es)?|in\\.)(?![a-zA-Z])`, "gi");

  // Does the recipe already give this measure in `system`, right after it ("180C (350F)", "25g/1oz")
  // or right before it ("180°C (350°F)" seen from the 350°F)?
  function alreadyPaired(text, start, end, system) {
    const after = text.slice(end, end + 18);
    const before = text.slice(Math.max(0, start - 22), start);
    return system === "us"
      ? /^\s*[(/,]\s*(?:about\s+)?\d[\d.,/½¼¾⅓⅔\s-]*\s?(°|º|degrees?)?\s?(F|fahrenheit|oz|ounces?|lbs?|pounds?|cups?|inch|in\b|")/i.test(after)
        || /\d\s?(°|º|degrees?)?\s?(F|fahrenheit|oz|ounces?|lbs?|pounds?|cups?|inch(es)?)\s*[(/]\s*$/i.test(before)
      : /^\s*[(/,]\s*(?:about\s+)?\d[\d.,/½¼¾⅓⅔\s-]*\s?(°|º|degrees?)?\s?(C|celsius|g\b|grams?|kg|ml|l\b|cm|mm)/i.test(after)
        || /\d\s?(°|º|degrees?)?\s?(C|celsius|g|grams?|kg|ml|l|cm|mm)\s*[(/]\s*$/i.test(before);
  }

  /* Adds the other system's measure in brackets after each temperature, weight, volume or length
     that isn't already in the person's system ("Bake at 180C" → "Bake at 180C (350°F)"). The
     original stays, so nothing in the recipe is lost. */
  // Pan and tin sizes: "20 x 30cm" → "20 x 30cm (8 x 12 inches)", "9x13-inch" → "(23 x 33 cm)"
  const DIM_RE = /(\d+(?:\.\d+)?)\s?(?:x|×|by)\s?(\d+(?:\.\d+)?)\s?-?\s?(cm|centimet(?:re|er)s?|in(?:ch(?:es)?)?\.?|")(?![a-zA-Z])/gi;
  function convertText(text, system) {
    let s = String(text || "");
    const MARK = "⁠";                                                  // invisible: "this size is already converted"
    s = s.replace(DIM_RE, (m, a, b, word, offset, whole) => {
      const isCm = /^c/i.test(word);
      if ((system === "metric") === isCm || alreadyPaired(whole, offset, offset + m.length, system)) return m;
      const f = isCm ? (x) => Math.round(Number(x) / 2.54) : (x) => Math.round(Number(x) * 2.54);
      return `${m}${MARK} (${f(a)} x ${f(b)} ${isCm ? "inches" : "cm"})`;
    });
    s = s.replace(TEMP_RE, (m, deg, scale, offset, whole) => {
      const isC = /^c/i.test(scale);
      if ((system === "us") === !isC) return m;                           // already in their scale
      if (alreadyPaired(whole, offset, offset + m.length, system)) return m;
      const n = Number(deg);
      if (isC && (n < 30 || n > 300)) return m;                            // not an oven temperature
      return `${m} (${isC ? `${ovenF(cToF(n))}°F` : `${niceTemp(fToC(n))}°C`})`;
    });
    s = s.replace(TEXT_AMOUNT_RE, (m, a, b, word, offset, whole) => {
      const unit = unitOf(word.replace(/\.$/, ""));
      const info = unit && UNITS[unit];
      if (!info || info.sys === "both" || info.sys === system) return m;
      if (whole[offset + m.length] === MARK || /\d\s?(x|×|by)\s?$/i.test(whole.slice(Math.max(0, offset - 6), offset))) return m;   // part of a size
      if (alreadyPaired(whole, offset, offset + m.length, system)) return m;
      const q = toNumber(a);
      if (!Number.isFinite(q)) return m;
      const conv = b && Number.isFinite(toNumber(b))
        ? `${formatBase(q * info.to, info.dim, system).replace(/ \S+$/, "")}-${formatBase(toNumber(b) * info.to, info.dim, system)}`
        : formatBase(q * info.to, info.dim, system);
      return `${m} (${conv})`;
    });
    return s.split(MARK).join("");
  }

  /* ---------- the shopping list ---------- */
  /* How much to buy, from a recipe amount: weights in g, volumes in ml, counts as numbers. Spoons,
     pinches and "to taste" give no amount (you buy a jar, not a teaspoon). */
  function shoppingAmount(text) {
    const a = parseAmount(text);
    if (a.qty == null) return null;
    const q = a.qtyMax || a.qty;                                          // ranges: plan for the top
    if (!a.unit) {
      if (/\b(pinch|dash|splash|handful|sprinkle|drizzle)\b/i.test(a.rest)) return null;
      return { v: q, u: "count" };
    }
    const info = UNITS[a.unit];
    if (info.dim === "spoon") return null;
    if (info.dim === "len") return null;
    return { v: Math.round(q * info.to * 10) / 10, u: info.dim === "mass" ? "g" : "ml" };
  }

  // Two amounts of the same food: added up when they're the same kind (weights with weights...)
  function addAmounts(a, b) {
    if (!a) return b || null;
    if (!b) return a;
    return a.u === b.u ? { v: Math.round((a.v + b.v) * 10) / 10, u: a.u } : a;
  }

  // Shown on the list, rounded up to what you'd actually buy
  function formatShopping(amount, system) {
    if (!amount || !Number.isFinite(amount.v)) return "";
    const { v, u } = amount;
    if (u === "count") return String(Math.ceil(v - 1e-9));
    if (u === "g") {
      if (system === "metric") return v >= 1000 ? `${Math.ceil(v / 100) / 10} kg` : `${Math.max(50, Math.ceil(v / 50) * 50)} g`;
      const oz = v / 28.35;
      if (oz >= 12) return `about ${frac(Math.ceil((oz / 16) * 4) / 4)} lb`;
      return `about ${Math.max(1, Math.ceil(oz))} oz`;
    }
    if (u === "ml") {
      if (system === "metric") return v >= 1000 ? `${Math.ceil(v / 100) / 10} l` : `${Math.max(50, Math.ceil(v / 50) * 50)} ml`;
      const cups = v / 236.6;
      if (v >= 3400) { const gal = Math.ceil((v / 3785) * 2) / 2; return `${frac(gal)} gallon${gal > 1 ? "s" : ""}`; }   // milk comes by the gallon
      if (cups > 4) return `about ${frac(Math.ceil((v / 946) * 2) / 2)} quart${v / 946 > 1.1 ? "s" : ""}`;
      if (cups >= 0.25) return `about ${frac(Math.ceil(cups * 4) / 4)} cup${cups > 1.1 ? "s" : ""}`;
      return `about ${Math.max(1, Math.ceil(v / 29.57))} fl oz`;
    }
    return "";
  }

  /* What someone typed on the list: "2 lemons" → { name: "lemons", amount: { v: 2, u: "count" } },
     "milk 1 gallon" → { name: "milk", amount: { v: 3785, u: "ml" } }, "500g mince" → 500 g. */
  function parseTyped(text) {
    const t = String(text || "").trim().replace(/\s+/g, " ");
    const front = new RegExp(`^(${NUM})(?:\\s*(?:-|–|to)\\s*(${NUM}))?\\s*([a-zA-Z"]+\\.?)?\\s+(.+)$`).exec(t);
    const back = new RegExp(`^(.+?)\\s+(${NUM})\\s*([a-zA-Z"]+\\.?)?$`).exec(t);
    const pick = (qty, word, name) => {
      const unit = unitOf(word);
      if (!unit && word) name = `${word} ${name}`;
      const amount = shoppingAmount(`${qty}${unit ? " " + unit : ""}`);
      return { name: name.trim(), amount };
    };
    if (front && /[a-z]/i.test(front[4])) return pick(front[2] || front[1], front[3], front[4]);
    if (back) return pick(back[2], back[3], back[1]);
    return { name: t, amount: null };
  }

  const api = { parseAmount, formatAmount, convertText, shoppingAmount, addAmounts, formatShopping, parseTyped, formatBase, unitOf, toNumber };
  (typeof window !== "undefined" ? window : globalThis).FFUnits = api;
})();
