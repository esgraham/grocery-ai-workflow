import { preferenceKey, productIdentity } from "./product-preferences.js";

export function productResultGroups(tool, args, data) {
  const groups = [];
  function add(store, storeId, item, products, checkedAt) {
    if (products === null) return;
    if (typeof storeId !== "string" || !storeId || typeof item !== "string" || !item ||
        !Array.isArray(products) || !Number.isFinite(Date.parse(checkedAt))) {
      throw new Error("Price search returned invalid product choices.");
    }
    const seen = new Set();
    const group = { store, storeId, item, checkedAt };
    group.id = preferenceKey(group);
    group.products = products.filter(product => {
      const identity = productIdentity(store, product);
      if (!identity) return true;
      if (seen.has(identity)) return false;
      seen.add(identity);
      return true;
    }).map(product => ({ ...product, identity: productIdentity(store, product) }));
    groups.push(group);
  }
  if (tool === "search_kroger_products") {
    add("kroger", data.krogerLocationId, args.preferenceItem ?? args.query, data.products, data.collectedAt);
  } else if (tool === "search_aldi_products") {
    add("aldi", data.storeId, args.preferenceItem ?? args.query, data.products, data.collectedAt);
  } else if (tool === "compare_basket") {
    for (const comparison of data.comparisons) {
      add("kroger", data.stores.krogerLocationId, comparison.item, comparison.kroger, comparison.collectedAt);
      add("aldi", comparison.aldiStoreId, comparison.item, comparison.aldi, comparison.collectedAt);
    }
  }
  return groups;
}
