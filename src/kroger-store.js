import { readLocalJson, writeLocalJson } from "./local-json.js";

function validate(store) {
  if (!store || typeof store.locationId !== "string" || !/^\d{8}$/.test(store.locationId) ||
      typeof store.zip !== "string" || !/^\d{5}$/.test(store.zip) ||
      typeof store.name !== "string" || !store.name.trim()) {
    throw new Error("Saved Kroger store requires an eight-digit locationId, five-digit ZIP, and store name.");
  }
  return { locationId: store.locationId, zip: store.zip, name: store.name };
}

export async function readKrogerStore(file) {
  const store = await readLocalJson(file);
  return store === undefined ? null : validate(store);
}

export async function saveKrogerStore(file, store) {
  const saved = validate(store);
  await writeLocalJson(file, saved);
  return saved;
}
