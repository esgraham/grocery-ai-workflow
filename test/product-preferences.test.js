import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  preferenceKey, productIdentity, readProductPreferences, saveProductPreference, refreshPreferredProduct,
} from "../src/product-preferences.js";
import { productResultGroups } from "../src/product-results.js";

const kroger = { store: "kroger", storeId: "01234567", item: "butter" };
const aldi = { store: "aldi", storeId: "Test ALDI", item: "butter" };
const butter = { productId: "0001111000011", name: "Organic butter", size: "16 oz", price: 5.49, promoPrice: 4.99 };
const aldiButter = { name: "Organic butter", size: "8 oz", price: 3.49, productUrl: "https://www.aldi.us/store/aldi/products/123-butter?query=butter" };

test("persists separate per-store choices without prices and safely saves concurrent selections", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "grocery-products-test-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const file = join(directory, "preferences.json");
  assert.deepEqual(await readProductPreferences(file), []);
  await Promise.all([
    saveProductPreference(file, kroger, butter),
    saveProductPreference(file, aldi, aldiButter),
  ]);
  let preferences = await readProductPreferences(file);
  assert.equal(preferences.length, 2);
  assert.equal(preferences.find(p => p.store === "kroger").identity, butter.productId);
  assert.equal(preferences.find(p => p.store === "aldi").identity, "https://www.aldi.us/store/aldi/products/123-butter");
  const disk = await readFile(file, "utf8");
  assert.ok(!disk.includes('"price"'));
  assert.ok(!disk.includes("promoPrice"));
  await saveProductPreference(file, { ...kroger, item: " Butter " }, { ...butter, productId: "0002222000022", price: 8.99 });
  preferences = await readProductPreferences(file);
  assert.equal(preferences.length, 2);
  assert.equal(preferences.find(p => p.store === "kroger").identity, "0002222000022");
  assert.notEqual(preferenceKey(kroger), preferenceKey({ ...kroger, storeId: "07654321" }));
});

test("uses a freshly fetched preferred product and does not silently substitute when it is missing", async () => {
  const preference = { ...kroger, identity: butter.productId, name: butter.name, size: butter.size };
  const other = { ...butter, productId: "0002222000022", name: "Regular butter", price: 2.49 };
  const updated = { ...butter, price: 6.29 };
  let calls = 0;
  const fresh = await refreshPreferredProduct("kroger", [other], preference, async saved => {
    calls++;
    assert.equal(saved.identity, butter.productId);
    return [updated];
  });
  assert.equal(calls, 1);
  assert.equal(fresh.preferredStatus, "found");
  assert.equal(fresh.products.find(p => p.productId === butter.productId).price, 6.29);
  const present = await refreshPreferredProduct("kroger", [updated], preference, async () => { throw new Error("Unnecessary lookup"); });
  assert.equal(present.products.length, 1);
  const missing = await refreshPreferredProduct("kroger", [other], preference, async () => []);
  assert.equal(missing.preferredStatus, "not found in fresh results");
  assert.equal(missing.preferred.identity, butter.productId);
  assert.deepEqual(missing.products, [other]);
  const noPreference = await refreshPreferredProduct("kroger", [other], null, async () => { throw new Error("Unnecessary lookup"); });
  assert.equal(noPreference.preferred, null);
});

test("matches ALDI choices by canonical product URL, not a similar name or old price", async () => {
  const identity = productIdentity("aldi", aldiButter);
  const preference = { ...aldi, identity, name: aldiButter.name, size: aldiButter.size };
  const fresh = await refreshPreferredProduct("aldi", [], preference, async () => [{ ...aldiButter, price: 4.29 }]);
  assert.equal(fresh.preferredStatus, "found");
  assert.equal(fresh.products[0].price, 4.29);
  const other = { ...aldiButter, productUrl: "https://www.aldi.us/store/aldi/products/999-butter" };
  assert.equal((await refreshPreferredProduct("aldi", [other], preference, async () => [other])).preferredStatus,
    "not found in fresh results");
});

test("turns basket results into store-specific choices and deduplicates stable IDs", () => {
  const groups = productResultGroups("compare_basket", {}, {
    stores: { krogerLocationId: kroger.storeId },
    comparisons: [{
      item: "butter", kroger: [butter, butter], aldi: [aldiButter], aldiStoreId: aldi.storeId,
      collectedAt: "2026-12-04T20:00:00.000Z",
    }],
  });

  assert.equal(groups.length, 2);
  assert.equal(groups[0].products.length, 1);
  assert.equal(groups[0].products[0].identity, butter.productId);
  assert.equal(groups[1].products[0].identity, productIdentity("aldi", aldiButter));
  assert.notEqual(groups[0].id, groups[1].id);
  assert.throws(() => productResultGroups("search_kroger_products", { query: "butter" }, {
    krogerLocationId: kroger.storeId, products: [], collectedAt: "invalid",
  }), /invalid product choices/);
});

test("refined retailer queries keep the original preference item at each store", () => {
    const args = { query: "organic salted butter", preferenceItem: "butter" };
    for (const [tool, data, expected] of [
      ["search_kroger_products", { krogerLocationId: kroger.storeId, products: [butter] }, kroger],
      ["search_aldi_products", { storeId: aldi.storeId, products: [aldiButter] }, aldi],
    ]) {
      const [group] = productResultGroups(tool, args, { ...data, collectedAt: new Date().toISOString() });
      assert.equal(group.item, "butter");
      assert.equal(group.id, preferenceKey(expected));
    }
});
