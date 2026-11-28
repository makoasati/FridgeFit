/* Placeholder until the USDA FoodKeeper table is built (npm run build-shelf-life, see scripts/build-foodkeeper.js).
 * With an empty table, every lookup returns null and freshness uses the AI's estimate. */
(function () {
  (typeof window !== "undefined" ? window : globalThis).FFShelfLife = { lookupShelfLife: () => null, version: "not built yet", size: 0 };
})();
