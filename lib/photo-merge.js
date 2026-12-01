// Fridge photos are read as several overlapping close-up tiles at once (faster, and the AI misses
// far less than on one wide shot). This puts the tiles' answers back together: positions go from
// "percent of the tile" to "percent of the photo", and food seen in two overlapping tiles (or in two
// photos of the same fridge) is listed once.

const CONFIDENCE = { high: 3, medium: 2, low: 1 };
const FILLER = new Set(["a", "an", "the", "of", "some", "fresh", "whole", "loose", "bag", "bags", "container", "containers",
  "carton", "cartons", "tub", "tubs", "pack", "package", "packet", "bunch", "box", "jar", "bottle", "half", "few", "small", "large"]);

// "Fresh baby spinach (bag)" and "Baby spinach" → "baby spinach"
export function normalName(name) {
  return String(name || "").toLowerCase()
    .replace(/\(.*?\)/g, " ")
    .replace(/\s+in (a|an|the)\s.*$/, " ")     // "parsley in a jar of water" → "parsley"
    .replace(/[^a-z\s]/g, " ")
    .split(/\s+/)
    .filter((w) => w && !FILLER.has(w))
    .map((w) => (w.length > 3 && w.endsWith("ies") ? `${w.slice(0, -3)}y`
      : w.length > 3 && /(oes|ches|shes|xes|sses)$/.test(w) ? w.slice(0, -2)
      : w.length > 3 && w.endsWith("s") && !w.endsWith("ss") ? w.slice(0, -1) : w))
    .join(" ");
}

// One name is the other with extra words ("apple" and "red apple")
function sameFood(a, b) {
  if (!a || !b) return false;
  if (a === b) return true;
  const wa = a.split(" "), wb = b.split(" ");
  const [short, long] = wa.length <= wb.length ? [wa, wb] : [wb, wa];
  return short.every((w) => long.includes(w)) && short[short.length - 1] === long[long.length - 1];
}

const near = (a, b, limit) => a.x == null || b.x == null || Math.hypot(a.x - b.x, a.y - b.y) <= limit;

// A spot on a tile → the same spot on the whole photo. box is the tile's place on the photo, in percent.
export function toPhoto(pt, box) {
  if (!box || !Number.isFinite(pt.x) || !Number.isFinite(pt.y)) return { x: null, y: null };
  return { x: box.x + (pt.x * box.w) / 100, y: box.y + (pt.y * box.h) / 100 };
}

/* tiles: [{ photo, box, items, unclear }] in reading order. Returns { items, unclear }, each with photo, x, y.
   Same photo: the same food within ~22% of the photo is one thing (it sat in the overlap of two tiles).
   Different photos: the same food is one thing (two shots of the same fridge), kept from the clearer view. */
export function mergeTiles(tiles) {
  const items = [];
  for (const t of tiles) {
    for (const raw of t.items || []) {
      const it = { ...raw, photo: t.photo, ...toPhoto(raw, t.box) };
      const key = normalName(it.name);
      // Also the same thing: right next to each other on one photo, with the same last word ("packaged ham" and "sliced ham")
      const head = (k) => k.split(" ").pop();
      const twin = items.find((o) => (sameFood(o._key, key) && (o.photo === it.photo ? near(o, it, 22) : true))
        || (o.photo === it.photo && o.x != null && it.x != null && head(o._key) === head(key) && near(o, it, 10)));
      if (!twin) { items.push({ ...it, _key: key }); continue; }
      if ((CONFIDENCE[it.confidence] || 0) > (CONFIDENCE[twin.confidence] || 0)) Object.assign(twin, it, { _key: key });
    }
  }
  const unclear = [];
  for (const t of tiles) {
    for (const raw of t.unclear || []) {
      const u = { ...raw, photo: t.photo, ...toPhoto(raw, t.box) };
      const dupe = unclear.some((o) => o.photo === u.photo && o.x != null && near(o, u, 10));
      const isItem = items.some((o) => o.photo === u.photo && o.x != null && u.x != null && near(o, u, 5));
      if (!dupe && !isItem) unclear.push(u);
    }
  }
  return { items: items.map(({ _key, ...it }) => it), unclear };
}

/* How to cut each photo, so a scan stays at about 8 AI calls in total, all sent at once.
   One photo gets 6 close-ups; with more photos each one gets fewer (they're usually close-ups already). */
export function tilePlan(photoCount) {
  if (photoCount <= 1) return 6;
  if (photoCount === 2) return 4;
  if (photoCount <= 4) return 2;
  return 1;
}
