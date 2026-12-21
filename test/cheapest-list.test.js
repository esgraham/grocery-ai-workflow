import assert from "node:assert/strict";
import { test } from "node:test";
import { buildCheapestList, anylistItems } from "../src/cheapest-list.js";
import { register } from "../vendor/anylist-mcp/src/tools/shopping.js";

function basket(kroger, aldi) {
  const preferences = [
    { store: "kroger", storeId: "01234567", item: " Butter ", identity: "111" },
    { store: "aldi", storeId: "Test ALDI", item: "butter", identity: "https://www.aldi.us/store/aldi/products/222-butter" },
  ];
  const groups = preferences.map((preference, index) => ({
    ...preference, checkedAt: "2026-12-12T20:00:00.000Z",
    products: [{
      productId: index ? undefined : preference.identity,
      productUrl: index ? preference.identity : undefined,
      name: index ? "ALDI butter" : "Kroger butter",
      ...(index ? aldi : kroger),
    }],
  }));
  return { preferences, groups, list: buildCheapestList(preferences, groups) };
}

test("chooses unit value rather than lowest package price, handles promotions, multipacks and estimates", () => {
  const { list } = basket({ size: "1 lb", price: 4, promoPrice: 3 }, { size: "2 x 4 oz", price: 2, priceIsEstimate: true });
  assert.equal(list.entries[0].store, "kroger");
  assert.equal(list.entries[0].price, 3);
  assert.equal(list.entries[0].unitPrice, 3 / 16);
  assert.deepEqual(list.unresolved, []);
  const estimated = basket({ size: "16 oz", price: 6, promoPrice: 0 }, { size: "1 lb", price: 3, priceIsEstimate: true }).list;
  assert.equal(estimated.entries[0].priceIsEstimate, true);
  const [exported] = anylistItems(estimated);
  assert.equal(exported.quantity, 1);
  assert.match(exported.notes, /Buy at ALDI \(Test ALDI\)/);
  assert.match(exported.notes, /\$3.00 per package \(estimated\)/);
  assert.match(exported.notes, /Checked: 2026-12-12/);
});

test("compares compatible volume/count/weight units and explicitly resolves ties", () => {
  for (const [first, second, unit] of [
    ["1 gal", "64 fl oz", "fl oz"],
    ["12 ct", "1 dozen", "each"],
    ["1000 g", "1 kg", "oz"],
  ]) {
    const list = basket({ size: first, price: 2 }, { size: second, price: 2 }).list;
    assert.equal(list.entries[0].unit, unit);
    assert.equal(list.unresolved.length, 0);
    if (unit !== "fl oz") {
      assert.equal(list.entries[0].tied, true);
      assert.equal(list.entries[0].store, "aldi");
    } else assert.equal(list.entries[0].store, "kroger");
  }
  const weighted = basket({ price: 4, priceBasis: "lb" }, { price: 0.3, priceBasis: "oz" }).list;
  assert.equal(weighted.entries[0].store, "kroger");
  assert.match(anylistItems(weighted)[0].notes, /\$4.00 \/ lb/);
});

test("never substitutes missing products or guesses missing/incompatible units and prices", () => {
  for (const product of [
    { size: "16 fl oz", price: 2 }, { size: "family pack", price: 2 },
    { size: "16 oz", price: null }, { size: "16 oz", price: -1 },
    { size: "16 oz", price: "2" }, { size: "0 oz", price: 2 },
    { size: "1 constructor", price: 2 }, { size: "16 oz", price: 2, priceBasis: "constructor" },
    { size: "16 oz", price: 2, currency: "CAD" },
  ]) {
    const { list } = basket({ size: "16 oz", price: 3 }, product);
    assert.deepEqual(list.entries, []);
    assert.equal(list.unresolved.length, 1);
    assert.deepEqual(anylistItems(list), []);
  }
  const { preferences, groups } = basket({ size: "16 oz", price: 3 }, { size: "16 oz", price: 2 });
  groups[0].products[0].productId = "999";
  assert.equal(buildCheapestList(preferences, groups).entries.length, 0);
  assert.equal(buildCheapestList(preferences.slice(0, 1), groups).unresolved.length, 1);
  groups[0].storeId = "99999999";
  assert.equal(buildCheapestList(preferences, groups).entries.length, 0);
});

test("AnyList append-only export skips existing checked and unchecked products; default add still works", async () => {
  let handler;
  const existing = [{ name: "Milk", checked: true, quantity: 3, notes: "Keep" },
    { name: "Butter", checked: false, quantity: 2, notes: "Keep too" }];
  const calls = [];
  const client = {
    targetList: { name: "Groceries", getItemByName: name => existing.find(item => item.name === name) },
    async connect(name) { assert.equal(name, "Groceries"); },
    async addItem(...args) { calls.push(args); },
  };
  register({ registerTool(_name, _schema, callback) { handler = callback; } }, async () => client);
  const before = structuredClone(existing);
  const response = await handler({
    action: "add_items", list_name: "Groceries", skip_existing: true,
    items: [{ name: "Milk", notes: "Replace" }, { name: "Butter", quantity: 1 }, { name: "Bread", notes: "ALDI $2" }],
  });
  assert.deepEqual(existing, before);
  assert.deepEqual(calls, [["Bread", 1, "ALDI $2", "other", null]]);
  assert.match(response.content[0].text, /Skipped existing item \(unchanged\): Milk/);
  await handler({ action: "add_items", list_name: "Groceries", items: ["Milk"] });
  assert.equal(calls.length, 2);
});
