import { preferenceKey, productIdentity } from "./product-preferences.js";
import { productPricing, pricingNotes } from "./product-pricing.js";

const units = {
  oz: ["oz", 1], lb: ["oz", 16], lbs: ["oz", 16],
  g: ["oz", 1 / 28.349523125], kg: ["oz", 1000 / 28.349523125],
  "fl oz": ["fl oz", 1], "fl. oz.": ["fl oz", 1],
  gal: ["fl oz", 128], gallon: ["fl oz", 128],
  qt: ["fl oz", 32], pt: ["fl oz", 16],
  ml: ["fl oz", 1 / 29.5735295625], l: ["fl oz", 1000 / 29.5735295625],
  ct: ["each", 1], count: ["each", 1], each: ["each", 1], dozen: ["each", 12],
};
const positive = value => typeof value === "number" && Number.isFinite(value) && value > 0;
const itemKey = item => item.trim().toLowerCase().replace(/\s+/g, " ");

function unitCost(product) {
  if (product.currency && product.currency !== "USD") return null;
  const pricing = productPricing(product);
  if (!pricing) return null;
  const { price } = pricing;
  const basis = product.priceBasis || "package";
  if (typeof basis !== "string") return null;
  if (basis !== "package") {
    const key = basis.toLowerCase();
    const unit = Object.hasOwn(units, key) ? units[key] : null;
    return unit ? { price, unitPrice: price / unit[1], unit: unit[0], priceBasis: basis, pricing } : null;
  }
  // Only parse unambiguous amounts; weight ounces and fluid ounces stay separate.
  const match = /^\s*(?:(\d+)\s*[xX]\s*)?(\d+(?:\.\d+)?)\s*([a-z. ]+)\s*$/i.exec(product.size || "");
  const key = match?.[3].trim().toLowerCase();
  const unit = key && Object.hasOwn(units, key) ? units[key] : null;
  const amount = match && Number(match[1] || 1) * Number(match[2]);
  if (!unit || !positive(amount)) return null;
  return { price, unitPrice: price / (amount * unit[1]), unit: unit[0], priceBasis: "package", pricing };
}

export function buildCheapestList(preferences, groups) {
  const items = new Map();
  for (const preference of preferences) {
    const key = itemKey(preference.item);
    if (!items.has(key)) items.set(key, []);
    items.get(key).push(preference);
  }
  const entries = [];
  const unresolved = [];
  for (const selections of items.values()) {
    const item = selections[0].item;
    if (selections.length !== 2 || new Set(selections.map(p => p.store)).size !== 2) {
      unresolved.push({ item, reason: "Select one product at Kroger and one at ALDI to compare." });
      continue;
    }
    const candidates = selections.map(preference => {
      const group = groups.find(group => preferenceKey(group) === preferenceKey(preference));
      const product = group?.products.find(product => productIdentity(preference.store, product) === preference.identity);
      const cost = product && unitCost(product);
      if (!cost) return null;
      return {
        item, store: preference.store, storeId: preference.storeId,
        name: product.name, size: product.size || "", identity: preference.identity,
        ...cost, priceIsEstimate: Boolean(product.priceIsEstimate), checkedAt: group.checkedAt,
      };
    });
    if (candidates.some(candidate => !candidate) || candidates[0].unit !== candidates[1].unit) {
      unresolved.push({ item, reason: "An exact selected product, valid price, or comparable package unit is missing. No substitute chosen." });
      continue;
    }
    candidates.sort((a, b) => Math.abs(a.unitPrice - b.unitPrice) < 1e-9
      ? a.store.localeCompare(b.store) : a.unitPrice - b.unitPrice);
    entries.push({
      ...candidates[0], comparedPrices: candidates,
      tied: Math.abs(candidates[0].unitPrice - candidates[1].unitPrice) < 1e-9,
    });
  }
  return { builtAt: new Date().toISOString(), entries, unresolved };
}

export function anylistItems(list) {
  return list.entries.map(entry => ({
    name: entry.name, quantity: 1,
    notes: [
      `Buy at ${entry.store === "kroger" ? "Kroger" : "ALDI"} (${entry.storeId})`,
      `For: ${entry.item}; size: ${entry.size || "unknown"}`,
      `Price: $${entry.price.toFixed(2)}${entry.priceBasis === "package" ? " per package" : ` / ${entry.priceBasis}`}${entry.priceIsEstimate ? " (estimated)" : ""}`,
      `Unit price: $${entry.unitPrice.toFixed(4)} / ${entry.unit}${entry.tied ? " (tied)" : ""}`,
      ...pricingNotes(entry.pricing),
      `Checked: ${entry.checkedAt}; not guaranteed checkout price or stock.`,
    ].join("\n"),
  }));
}
