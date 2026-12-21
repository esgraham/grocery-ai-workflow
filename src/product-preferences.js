import { resolve } from "node:path";
import { readLocalJson, writeLocalJson } from "./local-json.js";

export const productPreferencesFile = resolve(import.meta.dirname, "..", ".grocery", "product-preferences.json");

export function productIdentity(store, product) {
  if (store === "kroger") {
    return typeof product.productId === "string" && /^\d{1,20}$/.test(product.productId)
      ? product.productId : null;
  }
  if (store === "aldi" && typeof product.productUrl === "string") {
    const url = new URL(product.productUrl);
    if (url.origin !== "https://www.aldi.us" || !url.pathname.startsWith("/store/aldi/products/")) return null;
    return `${url.origin}${url.pathname}`;
  }
  return null;
}

export function preferenceKey({ store, storeId, item }) {
  return JSON.stringify([store, storeId, item.trim().toLowerCase().replace(/\s+/g, " ")]);
}

function validate(preference) {
  if (!preference || !["kroger", "aldi"].includes(preference.store) ||
      typeof preference.storeId !== "string" || !preference.storeId.trim() ||
      (preference.store === "kroger" && !/^\d{8}$/.test(preference.storeId)) ||
      typeof preference.item !== "string" || !preference.item.trim() ||
      typeof preference.name !== "string" || !preference.name.trim() ||
      typeof preference.size !== "string" ||
      productIdentity(preference.store, { productId: preference.identity, productUrl: preference.identity }) !== preference.identity) {
    throw new Error("Invalid saved product preference.");
  }
  return {
    store: preference.store, storeId: preference.storeId, item: preference.item.trim(),
    identity: preference.identity, name: preference.name, size: preference.size,
  };
}

export async function readProductPreferences(file = productPreferencesFile) {
  const data = await readLocalJson(file);
  if (data === undefined) return [];
  if (!Array.isArray(data)) throw new Error("Saved product preferences must be a list.");
  return data.map(validate);
}

let pendingSave = Promise.resolve();

export function saveProductPreference(file, group, product) {
  const save = async () => {
    const preference = validate({
      store: group.store, storeId: group.storeId, item: group.item,
      identity: productIdentity(group.store, product), name: product.name, size: product.size || "",
    });
    const preferences = await readProductPreferences(file);
    const key = preferenceKey(preference);
    const updated = preferences.filter(entry => preferenceKey(entry) !== key);
    updated.push(preference);
    await writeLocalJson(file, updated);
    return preference;
  };
  pendingSave = pendingSave.then(save, save);
  return pendingSave;
}

export async function refreshPreferredProduct(store, products, preference, lookup) {
  if (!preference) return { products, preferred: null, preferredStatus: null };
  const matches = product => productIdentity(store, product) === preference.identity;
  if (!products.some(matches)) {
    const additional = await lookup(preference);
    const preferred = additional.find(matches);
    if (preferred) products = [...products, preferred];
  }
  return { products, preferred: preference, preferredStatus: products.some(matches) ? "found" : "not found in fresh results" };
}
